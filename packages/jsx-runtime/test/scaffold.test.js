// packages/jsx-runtime/test/scaffold.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

test("build produces dist/index.js", () => {
  const compiled = join(__dirname, "..", "dist", "index.js");
  assert.ok(
    existsSync(compiled),
    `expected ${compiled} to exist — did you run the build?`,
  );
});

test("dist/index.js actually exports something", async () => {
  const mod = await import("../dist/index.js");
  assert.ok(Object.keys(mod).length > 0, "expected at least one export");
});
