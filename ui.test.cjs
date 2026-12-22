const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { chromium } = require("playwright");

const pageURL = "http://example.test/v0/resource/plugins/key-router/config";
const html = readFileSync(require.resolve("./ui.html"), "utf8");
const janeID = "antigravity-" + "a".repeat(64) + ".json";
const johnID = "antigravity-" + "b".repeat(64) + ".json";
const claudeID = "claude-1234abcd-jane@example.com.json";
const claudeKeyRule = "claude:apikey:d7a671265dc6";

async function openRouter(t, primary = [], access = [], extraFiles = []) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  let config = { users: [{ name: "Jane", "api-keys": ["example-client-key"], primary, access }] };
  const responses = {
    "/api-keys": { "api-keys": ["example-client-key"] },
    "/auth-files": { files: [
      { id: janeID, provider: "antigravity", email: "Jane@example.com" },
      { id: johnID, provider: "antigravity", email: "john@example.com" },
      { id: claudeID, provider: "claude", email: "jane@example.com" },
      ...extraFiles,
    ] },
    "/claude-api-key": { "claude-api-key": [{ "api-key": "sk-ant-test-key" }] },
  };
  await page.route("**/*", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === new URL(pageURL).pathname) return route.fulfill({ contentType: "text/html", body: html });
    if (path === "/v0/management/plugins/key-router/config") {
      if (route.request().method() === "PUT") config = route.request().postDataJSON();
      return route.fulfill({ json: config });
    }
    const response = responses[path.replace(/^\/v0\/management/, "")];
    return response ? route.fulfill({ json: response }) : route.fulfill({ status: 404 });
  });
  await page.addInitScript(() => localStorage.setItem("key-router:management-key", "example-management-key"));
  const reopen = async () => {
    await page.goto(pageURL);
    await page.locator("#app").waitFor({ state: "visible" });
  };
  const role = (label, name) => page.locator(".account").filter({
    has: page.getByText(label, { exact: true }),
  }).locator("label").filter({ hasText: new RegExp("^" + name + "$") });
  const save = async () => {
    await page.locator("#save").click();
    await page.getByText("Saved. The plugin reloads its configuration automatically.").waitFor();
    return config.users[0];
  };
  await reopen();
  return { page, role, reopen, save };
}

test("saves each assigned account once and keeps its role after reopening", async (t) => {
  const { page, role, reopen, save } = await openRouter(t);
  await role("Jane@example.com", "Primary").click();
  assert.ok(await role("Jane@example.com", "Primary").locator("input").isChecked());
  await role("Jane@example.com", "Primary").click();
  await role("john@example.com", "Access").click();
  await role("jane@example.com", "Primary").click();
  await role("API key sk-ant-t…-key", "Access").click();

  const saved = await save();
  assert.deepEqual(saved.primary, ["antigravity::" + janeID, "claude:jane@example.com"]);
  assert.deepEqual(saved.access, ["antigravity::" + johnID, claudeKeyRule]);

  await reopen();
  assert.ok(await role("Jane@example.com", "Primary").locator("input").isChecked());
  assert.ok(await role("john@example.com", "Access").locator("input").isChecked());
  assert.ok(await role("jane@example.com", "Primary").locator("input").isChecked());
  assert.ok(await role("API key sk-ant-t…-key", "Access").locator("input").isChecked());
  assert.ok(await page.locator("#save").isDisabled());
  await page.locator("#debug").check();
  assert.deepEqual(await save(), saved);
});

test("repairs duplicate email rules and preserves legacy file rules on save", async (t) => {
  const { role, save } = await openRouter(t,
    ["antigravity:jane@example.com", "antigravity:JANE@example.com"],
    [johnID, "claude:jane@example.com"]);
  assert.ok(await role("Jane@example.com", "Primary").locator("input").isChecked());
  assert.ok(await role("john@example.com", "Access").locator("input").isChecked());
  const saved = await save();
  assert.deepEqual(saved.primary, ["antigravity::" + janeID]);
  assert.deepEqual(saved.access, ["antigravity::" + johnID, "claude:jane@example.com"]);
});

test("does not grant access when a broken email rule identifies several files", async (t) => {
  const { page, role, save } = await openRouter(t, ["antigravity:jane@example.com"], [], [
    { id: "antigravity-" + "c".repeat(64) + ".json", provider: "antigravity", email: "JANE@example.com" },
  ]);
  assert.ok(await role("Jane@example.com", "No access").locator("input").isChecked());
  assert.ok(await role("JANE@example.com", "No access").locator("input").isChecked());
  assert.match(await page.locator("#message").textContent(), /ambiguous e-mail/);
  assert.deepEqual((await save()).primary, []);
});

test("drops absent or empty exact rules on save while preserving matching exact rules", async (t) => {
  const absentRule = "antigravity::antigravity-" + "c".repeat(64) + ".json";
  const matchingExact = "claude::" + claudeID;
  const { page, role, reopen, save } = await openRouter(t, [absentRule, matchingExact], ["antigravity::"]);
  assert.ok(await role("jane@example.com", "Primary").locator("input").isChecked());
  const msg = await page.locator("#message").textContent();
  assert.match(msg, /Dropped 2 rule\(s\)/);
  assert.doesNotMatch(msg, /Converted/);

  const saved = await save();
  assert.deepEqual(saved.primary, [matchingExact]);
  assert.deepEqual(saved.access, []);

  await reopen();
  assert.ok(await role("jane@example.com", "Primary").locator("input").isChecked());
  assert.ok(await page.locator("#save").isDisabled());
});

test("can revoke one file when two accounts share a provider and e-mail", async (t) => {
  const otherID = "claude-5678abcd-jane@example.com.json";
  const { page, reopen, save } = await openRouter(t, ["claude:jane@example.com"], [], [
    { id: otherID, provider: "claude", email: "jane@example.com" },
  ]);
  const claudeAccounts = page.locator(".account").filter({ hasText: "jane@example.com" }).filter({ hasText: "claude" });
  await claudeAccounts.nth(1).getByText("No access", { exact: true }).click();
  assert.deepEqual((await save()).primary, ["claude::" + claudeID]);
  await reopen();
  assert.ok(await claudeAccounts.nth(0).locator("input[value=primary]").isChecked());
  assert.ok(await claudeAccounts.nth(1).locator("input[value=none]").isChecked());
});

test("does not turn blank rules into access grants for accounts with blank e-mail", async (t) => {
  const blankEmailID = "antigravity-" + "d".repeat(64) + ".json";
  const wsEmailID = "antigravity-" + "e".repeat(64) + ".json";
  const { page, role, reopen, save } = await openRouter(t, ["   "], ["antigravity:"], [
    { id: blankEmailID, provider: "antigravity", email: "" },
    { id: wsEmailID, provider: "antigravity", email: "   " },
  ]);
  assert.ok(await role(blankEmailID, "No access").locator("input").isChecked());
  assert.ok(await role(wsEmailID, "No access").locator("input").isChecked());
  const msg = await page.locator("#message").textContent();
  assert.match(msg, /Dropped 2 rule\(s\)/);
  assert.doesNotMatch(msg, /Converted|ambiguous e-mail/);

  const saved = await save();
  assert.deepEqual(saved.primary, []);
  assert.deepEqual(saved.access, []);

  await reopen();
  assert.ok(await role(blankEmailID, "No access").locator("input").isChecked());
  assert.ok(await role(wsEmailID, "No access").locator("input").isChecked());
  assert.ok(await page.locator("#save").isDisabled());
});

test("preserves an exact rule when moving an email-named account between tiers", async (t) => {
  const exactClaude = "claude::" + claudeID;
  const { page, role, reopen, save } = await openRouter(t, [exactClaude]);

  await role("jane@example.com", "Access").click();
  let saved = await save();
  assert.deepEqual(saved.primary, []);
  assert.deepEqual(saved.access, [exactClaude]);

  await role("jane@example.com", "Primary").click();
  saved = await save();
  assert.deepEqual(saved.primary, [exactClaude]);
  assert.deepEqual(saved.access, []);

  await reopen();
  assert.ok(await role("jane@example.com", "Primary").locator("input").isChecked());
  assert.ok(await page.locator("#save").isDisabled());

  await role("jane@example.com", "No access").click();
  await role("jane@example.com", "Primary").click();
  await role("jane@example.com", "Access").click();
  saved = await save();
  assert.deepEqual(saved.primary, []);
  assert.deepEqual(saved.access, ["claude:jane@example.com"]);
});
