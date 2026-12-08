import { chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildInactiveAntigravityProbeEnv,
  fetchInactiveAntigravityAccountUsage,
  isEligibleInactiveAntigravityCredential,
  sweepStaleInactiveAntigravityHomes
} from './antigravity-inactive-account-usage'
import { ANTIGRAVITY_USAGE_ARGS } from './antigravity-usage-command'
import type { HostAntigravityRunner } from './antigravity-usage-host-program'

const VALID_USAGE_STDOUT = `${JSON.stringify({
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini models',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.8,
              reset_time: '2026-12-12T00:00:00Z',
              disabled: false
            }
          ]
        }
      ]
    }
  }
})}\n`

function makeCredential(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    auth_method: 'consumer',
    token: {
      access_token: 'access-old',
      refresh_token: 'refresh-1',
      expiry: '2026-01-01T00:00:00Z'
    },
    ...overrides
  })
}

let tempDir = ''
let realHome = ''
let usageRoot = ''

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'orca-agy-inactive-'))
  realHome = join(tempDir, 'real-home')
  usageRoot = join(tempDir, 'usage-root')
  await mkdir(join(realHome, '.gemini', 'antigravity-cli'), { recursive: true, mode: 0o700 })
})

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true })
})

function makeRunner(run: HostAntigravityRunner['run']): HostAntigravityRunner {
  return {
    homePath: realHome,
    env: {
      PATH: '/usr/bin',
      HOME: realHome,
      AGY_ADC_AUTH: '1',
      GEMINI_API_KEY: 'secret-key',
      GOOGLE_APPLICATION_CREDENTIALS: '/tmp/adc.json',
      GEMINI_HOME: '/tmp/custom-gemini'
    },
    platform: 'linux',
    run,
    verifyVersion: async () => ({ supported: true, version: '1.5.26' })
  }
}

describe('antigravity-inactive-account-usage', () => {
  it('obeys R1/R2/R3/R6/R9: unmodified args, private HOME + SSH_CONNECTION + force file storage, scrubbed env, 0600 token, copied installation_id, cleanup', async () => {
    const installIdPath = join(realHome, '.gemini', 'antigravity-cli', 'installation_id')
    await writeFile(installIdPath, 'device-install-id-123\n', { mode: 0o600 })
    const cred = makeCredential()

    let observedPrivateHome = ''
    let observedArgs: readonly string[] = []
    let observedEnv: NodeJS.ProcessEnv = {}
    let observedTokenMode = 0
    let observedCopiedInstallId = ''

    const runner = makeRunner(async (args, _timeoutMs, opts) => {
      observedArgs = args
      observedEnv = opts?.env ?? {}
      observedPrivateHome = observedEnv.HOME ?? ''
      const cliDir = join(observedPrivateHome, '.gemini', 'antigravity-cli')
      const tokenStat = await stat(join(cliDir, 'antigravity-oauth-token'))
      observedTokenMode = tokenStat.mode & 0o777
      observedCopiedInstallId = await readFile(join(cliDir, 'installation_id'), 'utf8')
      return { code: 0, signal: null, stdout: VALID_USAGE_STDOUT, stderr: '', timedOut: false }
    })

    const result = await fetchInactiveAntigravityAccountUsage(
      { id: 'acct-a', credentials: cred },
      runner,
      { usageRootDir: usageRoot, now: () => 1_700_000_000_000 }
    )

    expect(result.kind).toBe('ok')
    expect(observedArgs).toEqual(ANTIGRAVITY_USAGE_ARGS)
    expect(observedArgs).not.toContain('--disable-slash-commands')
    expect(observedPrivateHome).not.toBe(realHome)
    expect(observedPrivateHome.startsWith(usageRoot)).toBe(true)
    expect(observedEnv.USERPROFILE).toBe(observedPrivateHome)
    expect(observedEnv.SSH_CONNECTION).toBeUndefined()
    expect(observedEnv.AGY_ACP_FORCE_FILE_STORAGE).toBeUndefined()
    expect(observedEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1')
    expect(observedEnv.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('true')
    expect(observedEnv.AGY_ADC_AUTH).toBeUndefined()
    expect(observedEnv.GEMINI_API_KEY).toBeUndefined()
    expect(observedEnv.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined()
    expect(observedEnv.GEMINI_HOME).toBeUndefined()
    expect(observedTokenMode).toBe(0o600)
    expect(observedCopiedInstallId).toBe('device-install-id-123\n')
    expect(await readFile(installIdPath, 'utf8')).toBe('device-install-id-123\n')
    // Private home is deleted after the read.
    await expect(lstat(observedPrivateHome)).rejects.toThrow()
  })

  it('obeys R10: returns refreshed token when agy updates the private token file and deletes private home', async () => {
    const oldCred = makeCredential()
    const newCred = makeCredential({
      token: {
        access_token: 'access-fresh',
        refresh_token: 'refresh-1',
        expiry: '2026-12-08T20:00:00Z'
      }
    })
    let privateHome = ''

    const runner = makeRunner(async (_args, _timeoutMs, opts) => {
      privateHome = opts?.env?.HOME ?? ''
      const tokenPath = join(privateHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
      await writeFile(tokenPath, newCred, { mode: 0o600 })
      await chmod(tokenPath, 0o600)
      return { code: 0, signal: null, stdout: VALID_USAGE_STDOUT, stderr: '', timedOut: false }
    })

    const result = await fetchInactiveAntigravityAccountUsage(
      { id: 'acct-b', credentials: oldCred },
      runner,
      { usageRootDir: usageRoot, now: () => 1_700_000_000_000 }
    )

    expect(result.kind).toBe('ok')
    if (result.kind === 'ok') {
      expect(result.refreshedCredentials).toBe(newCred)
    }
    await expect(lstat(privateHome)).rejects.toThrow()
  })

  it('obeys R4: skips non-Google credentials without spawning and flags interactive sign-in stderr', async () => {
    expect(
      isEligibleInactiveAntigravityCredential(makeCredential({ auth_method: 'gemini-api-key' }))
    ).toBe(false)
    expect(
      isEligibleInactiveAntigravityCredential(makeCredential({ auth_method: 'agent-platform' }))
    ).toBe(false)
    expect(isEligibleInactiveAntigravityCredential('not-json')).toBe(false)
    expect(
      isEligibleInactiveAntigravityCredential(makeCredential({ auth_method: 'consumer' }))
    ).toBe(true)
    expect(
      isEligibleInactiveAntigravityCredential(makeCredential({ auth_method: 'oauth-personal' }))
    ).toBe(true)

    const runSpy = vi.fn()
    const skipResult = await fetchInactiveAntigravityAccountUsage(
      { id: 'acct-key', credentials: makeCredential({ auth_method: 'gemini-api-key' }) },
      makeRunner(runSpy),
      { usageRootDir: usageRoot }
    )
    expect(skipResult).toEqual({ kind: 'skipped' })
    expect(runSpy).not.toHaveBeenCalled()

    const holdResult = await fetchInactiveAntigravityAccountUsage(
      { id: 'acct-hold', credentials: makeCredential() },
      makeRunner(async () => ({
        code: 1,
        signal: null,
        stdout: '',
        stderr: 'Authentication required. Please visit the URL https://accounts.google.com/...',
        timedOut: false
      })),
      { usageRootDir: usageRoot }
    )
    expect(holdResult).toEqual({ kind: 'sign-in-hold', refreshedCredentials: null })
  })

  it('cleans up private home even when runner throws and skips win32', async () => {
    let privateHome = ''
    const runner = makeRunner(async (_args, _timeoutMs, opts) => {
      privateHome = opts?.env?.HOME ?? ''
      throw new Error('process died mid-step')
    })

    await expect(
      fetchInactiveAntigravityAccountUsage(
        { id: 'acct-err', credentials: makeCredential() },
        runner,
        {
          usageRootDir: usageRoot
        }
      )
    ).rejects.toThrow('process died mid-step')
    await expect(lstat(privateHome)).rejects.toThrow()

    const winSpy = vi.fn()
    const winResult = await fetchInactiveAntigravityAccountUsage(
      { id: 'acct-win', credentials: makeCredential() },
      { ...makeRunner(winSpy), platform: 'win32' },
      { usageRootDir: usageRoot }
    )
    expect(winResult).toEqual({ kind: 'skipped' })
    expect(winSpy).not.toHaveBeenCalled()
  })

  it('sets AGY_CLI_FORCE_FILE_TOKEN_STORAGE without faking SSH_CONNECTION and sweeps stale homes', async () => {
    const env = buildInactiveAntigravityProbeEnv(
      { AGY_ADC_AUTH: '1', AGY_ACP_FORCE_FILE_STORAGE: '1' },
      '/tmp/priv'
    )
    expect(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1')
    expect(env.SSH_CONNECTION).toBeUndefined()
    expect(env.AGY_ACP_FORCE_FILE_STORAGE).toBeUndefined()
    expect(env.AGY_ADC_AUTH).toBeUndefined()

    const orphan = join(usageRoot, 'orphan-crash-home')
    await mkdir(orphan, { recursive: true, mode: 0o700 })
    await writeFile(join(orphan, 'leftover'), 'x', { mode: 0o600 })
    await sweepStaleInactiveAntigravityHomes(usageRoot)
    await expect(lstat(orphan)).rejects.toThrow()
  })

  it('obeys R2: latches runtime when a billed model turn is observed', async () => {
    const billedStdout = JSON.stringify({
      type: 'result',
      subtype: 'success',
      num_turns: 1,
      total_cost_usd: 0.01,
      result: 'Hello!'
    })
    const runSpy = vi.fn(async () => ({
      code: 0,
      signal: null,
      stdout: billedStdout,
      stderr: '',
      timedOut: false
    }))

    const first = await fetchInactiveAntigravityAccountUsage(
      { id: 'acct-billed', credentials: makeCredential() },
      makeRunner(runSpy),
      { usageRootDir: usageRoot }
    )
    expect(first).toEqual({ kind: 'unsupported-runtime' })
    expect(runSpy).toHaveBeenCalledTimes(1)

    // Subsequent call must not spawn agy at all.
    const second = await fetchInactiveAntigravityAccountUsage(
      { id: 'acct-billed-2', credentials: makeCredential() },
      makeRunner(runSpy),
      { usageRootDir: usageRoot }
    )
    expect(second).toEqual({ kind: 'unsupported-runtime' })
    expect(runSpy).toHaveBeenCalledTimes(1)
  })
})
