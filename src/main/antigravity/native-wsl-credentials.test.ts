import { execFileSync, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { writeAntigravitySelectionCredential } from './native-account-selection-commit'
import type { StoredAntigravityAccount } from './native-account-store'
import { credential } from './native-account-test-fixtures'
import { createAntigravityWslCredentialBackend } from './native-wsl-credentials'

const AGY_LOGIN = 'login agy wrote during the switch'

// Why: the guest script needs sh and GNU coreutils, as in the WSL guest; Linux CI runs it.
describe.skipIf(process.platform !== 'linux')('antigravity WSL credential write', () => {
  it.each([
    { when: 'before the move aside', shim: 'mktemp', liveBefore: 'selected login' },
    { when: 'after the move aside', shim: 'mv', liveBefore: 'selected login' },
    { when: 'when no login existed', shim: 'mktemp', liveBefore: null }
  ])('keeps a login agy writes $when', async ({ shim, liveBefore }) => {
    const home = await mkdtemp(join(tmpdir(), 'orca-wsl-credentials-'))
    try {
      const credentialDir = join(home, '.gemini', 'antigravity-cli')
      const live = join(credentialDir, 'antigravity-oauth-token')
      const shimDir = join(home, 'bin')
      await mkdir(credentialDir, { recursive: true })
      await mkdir(shimDir)
      if (liveBefore !== null) {
        await writeFile(live, liveBefore, { mode: 0o600 })
      }
      // Stands in for agy: writes its login once, around the shimmed command's first run.
      await writeFile(
        join(shimDir, shim),
        `#!/bin/sh
agy() { [ -e "$ORCA_TEST_MARKER" ] || { : > "$ORCA_TEST_MARKER"; umask 077; printf '%s' '${AGY_LOGIN}' > "$ORCA_TEST_LIVE"; }; }
[ "$ORCA_TEST_SHIM" = mv ] || agy
"$ORCA_TEST_REAL" "$@" || exit
[ "$ORCA_TEST_SHIM" != mv ] || agy
`,
        { mode: 0o755 }
      )
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: home,
        PATH: `${shimDir}${delimiter}${process.env.PATH ?? ''}`,
        ORCA_TEST_LIVE: live,
        ORCA_TEST_MARKER: join(home, 'agy-wrote'),
        ORCA_TEST_SHIM: shim,
        ORCA_TEST_REAL: execFileSync('sh', ['-c', `command -v ${shim}`], {
          encoding: 'utf8'
        }).trim()
      }
      const backend = createAntigravityWslCredentialBackend('Ubuntu', {
        runningState: async () => 'running',
        // Runs a guest script the way wsl.exe does: `sh -c <script> -- <args>`, with input on stdin.
        run: (spec) =>
          new Promise((resolve, reject) => {
            const child = spawn('sh', ['-c', spec.script ?? '', '--', ...(spec.args ?? [])], {
              env,
              stdio: ['pipe', 'pipe', 'ignore']
            })
            let stdout = ''
            child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
              stdout += chunk
            })
            child.on('error', reject)
            child.on('close', (code) => resolve({ code, stdout, timedOut: false }))
            child.stdin.end(spec.input ?? '')
          })
      })

      await expect(backend.write(credential('b', 1), liveBefore)).rejects.toThrow(
        /changed during selection/
      )
      expect(await readFile(live, 'utf8')).toBe(AGY_LOGIN)
      expect(await readdir(credentialDir)).toEqual(['antigravity-oauth-token'])
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})

const selected: StoredAntigravityAccount = {
  id: 'work',
  email: 'work@example.com',
  subject: null,
  authMethod: 'oauth-personal',
  createdAt: 0,
  updatedAt: 0,
  credentials: JSON.stringify({
    auth_method: 'oauth-personal',
    token: { access_token: 'access-token', refresh_token: 'refresh-token' }
  })
}

it.each([
  {
    when: 'the readback fails after the guest replaced the credential',
    result: { code: 0, stdout: '', timedOut: false },
    // The distro is running for the guest write and has stopped by the readback.
    stopsAfterWrite: true
  },
  {
    when: 'the guest write is cut off by the timeout',
    result: { code: null, stdout: '', timedOut: true },
    stopsAfterWrite: false
  }
])('publishes a WSL switch when $when', async ({ result, stopsAfterWrite }) => {
  let checks = 0
  const backend = createAntigravityWslCredentialBackend('Ubuntu', {
    runningState: async () => (stopsAfterWrite && ++checks > 1 ? 'stopped' : 'running'),
    run: async () => result
  })
  const wrote = vi.fn()

  const error = await writeAntigravitySelectionCredential(backend, selected, null, wrote).catch(
    (caught: unknown) => caught
  )

  expect(error).toMatchObject({ published: true })
  expect(wrote).toHaveBeenCalledOnce()
})
