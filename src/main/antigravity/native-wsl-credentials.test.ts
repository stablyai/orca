import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { writeAntigravitySelectionCredential } from "./native-account-selection-commit";
import type { StoredAntigravityAccount } from "./native-account-store";
import { credential } from "./native-account-test-fixtures";
import { createAntigravityWslCredentialBackend } from "./native-wsl-credentials";

// Why: the guest script needs sh and GNU coreutils, as in the WSL guest; Linux CI runs it.
describe.skipIf(process.platform !== "linux")(
  "antigravity WSL credential write",
  () => {
    it.each([
      {
        name: "a login is replaced",
        liveBefore: "selected login",
        selected: "selected login",
      },
      { name: "no login existed", liveBefore: null, selected: null },
    ])(
      "keeps a login agy writes after the hash check when $name",
      async ({ liveBefore, selected }) => {
        const home = await mkdtemp(join(tmpdir(), "orca-wsl-credentials-"));
        try {
          const credentialDir = join(home, ".gemini", "antigravity-cli");
          const live = join(credentialDir, "antigravity-oauth-token");
          const shimDir = join(home, "bin");
          const marker = join(home, "agy-wrote");
          await mkdir(credentialDir, { recursive: true });
          await mkdir(shimDir);
          if (liveBefore !== null) {
            await writeFile(live, liveBefore, { mode: 0o600 });
          }
          // agy writes its login after the hash check, at the writer's first mktemp.
          await writeFile(
            join(shimDir, "mktemp"),
            `#!/bin/sh
if [ ! -e "$ORCA_TEST_MARKER" ]; then
  : > "$ORCA_TEST_MARKER"
  umask 077
  printf '%s' 'login agy wrote after the hash check' > "$ORCA_TEST_LIVE"
fi
exec "$ORCA_TEST_REAL_MKTEMP" "$@"
`,
            { mode: 0o755 },
          );
          const env: NodeJS.ProcessEnv = {
            ...process.env,
            HOME: home,
            PATH: `${shimDir}${delimiter}${process.env.PATH ?? ""}`,
            ORCA_TEST_LIVE: live,
            ORCA_TEST_MARKER: marker,
            ORCA_TEST_REAL_MKTEMP: execFileSync(
              "sh",
              ["-c", "command -v mktemp"],
              {
                encoding: "utf8",
              },
            ).trim(),
          };
          const backend = createAntigravityWslCredentialBackend("Ubuntu", {
            runningState: async () => "running",
            // Runs a guest script the way wsl.exe does: `sh -c <script> -- <args>`, with input on stdin.
            run: (spec) =>
              new Promise<{
                code: number | null;
                stdout: string;
                timedOut: boolean;
              }>((resolve, reject) => {
                if (spec.script === undefined) {
                  reject(new Error("expected a script"));
                  return;
                }
                const child = spawn(
                  "sh",
                  ["-c", spec.script, "--", ...(spec.args ?? [])],
                  {
                    env,
                    stdio: ["pipe", "pipe", "ignore"],
                  },
                );
                let stdout = "";
                child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
                  stdout += chunk;
                });
                child.on("error", reject);
                child.on("close", (code) =>
                  resolve({ code, stdout, timedOut: false }),
                );
                child.stdin.end(spec.input ?? "");
              }),
          });

          await expect(
            backend.write(credential("b", 1), selected),
          ).rejects.toThrow(/changed during selection/);
          expect(await readFile(live, "utf8")).toBe(
            "login agy wrote after the hash check",
          );
        } finally {
          await rm(home, { recursive: true, force: true });
        }
      },
    );
  },
);

it("publishes a WSL switch when the readback fails after the guest replaced the credential", async () => {
  const selected: StoredAntigravityAccount = {
    id: "work",
    email: "work@example.com",
    subject: null,
    authMethod: "oauth-personal",
    createdAt: 0,
    updatedAt: 0,
    credentials: JSON.stringify({
      auth_method: "oauth-personal",
      token: { access_token: "access-token", refresh_token: "refresh-token" },
    }),
  };
  let checks = 0;
  // The distro is running for the guest write and has stopped by the readback.
  const backend = createAntigravityWslCredentialBackend("Ubuntu", {
    runningState: async () => (++checks === 1 ? "running" : "stopped"),
    run: async () => ({ code: 0, stdout: "", timedOut: false }),
  });
  const wrote = vi.fn();

  const error = await writeAntigravitySelectionCredential(
    backend,
    selected,
    null,
    wrote,
  ).catch((caught: unknown) => caught);

  expect(error).toMatchObject({ published: true });
  expect(wrote).toHaveBeenCalledOnce();
});
