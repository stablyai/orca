import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as ProcessHost from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import { runEnvironmentDoctor } from './environment-doctor'
import { checkGit } from './environment-doctor-git'
import { createHostEnvironmentDoctorDeps } from './environment-doctor-host'
import { buildLocalPreflightEnv } from '../preflight/preflight-local-env'

vi.mock('../preflight/preflight-local-env')
vi.mock('../claude-accounts/runtime-auth/keychain', () => ({
  readActiveClaudeKeychainCredentialsStrict: async () => null
}))
vi.mock('@orca/process-host', async (original) => ({
  ...(await original<typeof ProcessHost>()),
  runProcess: async () => ({ code: 0, stdout: '', stderr: '', timedOut: false })
}))

it('defers a probe that could spend a renewal token and still checks Foundry', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-doctor-'))
  try {
    await writeFile(
      join(dir, '.credentials.json'),
      JSON.stringify({
        claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt: 1_700_000_000_000 }
      })
    )
    const deps = {
      ...createHostEnvironmentDoctorDeps(),
      prepare: async () => {},
      findCommands: async () => new Set<string>(),
      detectAgents: async () => ['claude']
    }
    const probe = async (foundry: string) => {
      vi.mocked(buildLocalPreflightEnv).mockResolvedValue({
        CLAUDE_CONFIG_DIR: dir,
        CLAUDE_CODE_USE_FOUNDRY: foundry
      })
      const result = await runEnvironmentDoctor({ worktreePath: dir }, deps)
      return result.checks.find((entry) => entry.id === 'agent.claude')
    }
    const deferred = await probe('off')
    expect(deferred?.status).toBe('warn')
    expect(deferred?.message).toMatch(/not checked/i)
    expect(deferred?.message).not.toMatch(/not signed in/i)
    expect(deferred?.remediation).not.toMatch(/claude auth (?:login|logout)/i)
    expect((await probe('1'))?.status).toBe('pass')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('waits for an aborted push probe to finish before returning on fetch failure', async () => {
  let pushSettled = false
  const deps = {
    ...createHostEnvironmentDoctorDeps(),
    platform: 'win32' as const,
    run: async (_program: string, args: readonly string[], options: { signal?: AbortSignal }) => {
      if (args[0] === 'remote') {
        return { code: 0, stdout: 'origin\n', stderr: '', timedOut: false }
      }
      if (args[0] === 'rev-parse') {
        return { code: 0, stdout: 'abc\n', stderr: '', timedOut: false }
      }
      if (args[0] === 'ls-remote') {
        return { code: 128, stdout: '', stderr: 'no', timedOut: false }
      }
      if (args[0] === 'push') {
        await new Promise<void>((resolve) =>
          options.signal?.addEventListener(
            'abort',
            () =>
              setTimeout(() => {
                pushSettled = true
                resolve()
              }, 10),
            { once: true }
          )
        )
      }
      return { code: 1, stdout: '', stderr: '', timedOut: false }
    }
  }
  const checks = await checkGit({ kind: 'checkout', root: '.', commonDir: '.git' }, deps)
  expect(checks[0]).toMatchObject({ id: 'git.fetch', status: 'fail' })
  expect(pushSettled).toBe(true)
})
