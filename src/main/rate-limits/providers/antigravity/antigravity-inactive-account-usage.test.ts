import { chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchInactiveAntigravityAccountUsage } from './antigravity-inactive-account-usage'
import { ANTIGRAVITY_USAGE_ARGS } from './antigravity-usage-command'
import type { HostAntigravityRunner } from './antigravity-usage-host-program'

const VALID_USAGE_STDOUT =
  '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini models","buckets":[{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.8,"reset_time":"2026-12-12T00:00:00Z","disabled":false}]}]}}}\n'

const makeCredential = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    auth_method: 'consumer',
    token: {
      access_token: 'access-old',
      refresh_token: 'refresh-1',
      expiry: '2026-01-01T00:00:00Z'
    },
    ...overrides
  })

let tempDir = ''
let realHome = ''
let usageRoot = ''

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'orca-agy-inactive-'))
  realHome = join(tempDir, 'real-home')
  usageRoot = join(tempDir, 'usage-root')
  await mkdir(join(realHome, '.gemini', 'antigravity-cli'), { recursive: true, mode: 0o700 })
  await writeFile(installIdPath(), 'device-install-id-123\n', { mode: 0o600 })
})
const installIdPath = (): string => join(realHome, '.gemini', 'antigravity-cli', 'installation_id')

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true })
})

const probeResult = (stdout: string, code = 0, stderr = '') => ({
  code,
  signal: null,
  stdout,
  stderr,
  timedOut: false
})

function makeRunner(
  run: HostAntigravityRunner['run'],
  verifiedVersion = '1.5.21'
): HostAntigravityRunner & { verifiedVersion: string } {
  return {
    homePath: realHome,
    env: {
      PATH: '/usr/bin',
      HOME: realHome,
      AGY_ADC_AUTH: '1',
      AGY_ACP_FORCE_FILE_STORAGE: '1',
      GEMINI_API_KEY: 'secret-key',
      GOOGLE_APPLICATION_CREDENTIALS: '/tmp/adc.json',
      GEMINI_HOME: '/tmp/custom-gemini',
      GEMINI_DIR: '/tmp/custom-gemini-dir',
      XDG_CONFIG_HOME: '/tmp/real-xdg',
      AGY_ENABLE_SHARED_SERVER: '1',
      AGY_CLI_EMBEDDED: '1',
      AGY_CLI_TOKEN_SEEDED: '1',
      AGY_ACCOUNT: 'active@example.com',
      ANTIGRAVITY_APP_DATA_DIR: '/tmp/real-agy-data',
      ANTIGRAVITY_CONFIG_REL_DIR: '.gemini/config',
      ANTIGRAVITY_GEMINI_DIR: '/tmp/real-gemini',
      JETSKI_APP_DATA_DIR: '/tmp/real-jetski',
      JETSKI_OAUTH_TOKEN: 'leaked-token'
    },
    platform: 'linux',
    run,
    verifyVersion: async () => ({ supported: true, version: verifiedVersion }),
    verifiedVersion
  }
}

describe('antigravity-inactive-account-usage', () => {
  it('runs with unmodified args, private HOME + AGY_CLI_FORCE_FILE_TOKEN_STORAGE, scrubbed env, 0600 token, copied installation_id, cleanup', async () => {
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
      return probeResult(VALID_USAGE_STDOUT)
    })

    const result = await fetchInactiveAntigravityAccountUsage(
      { id: 'acct-a', credentials: cred },
      runner,
      { usageRootDir: usageRoot, now: () => 1_700_000_000_000 }
    )

    expect(result.kind).toBe('ok')
    expect(observedArgs).toEqual(ANTIGRAVITY_USAGE_ARGS)
    expect(observedArgs).not.toContain('--disable-slash-commands')
    expect(observedPrivateHome.startsWith(usageRoot)).toBe(true)
    expect(observedEnv.USERPROFILE).toBe(observedPrivateHome)
    for (const key of [
      'SSH_CONNECTION',
      'AGY_ACP_FORCE_FILE_STORAGE',
      'AGY_ADC_AUTH',
      'GEMINI_API_KEY',
      'GOOGLE_APPLICATION_CREDENTIALS',
      'GEMINI_HOME',
      'GEMINI_DIR',
      'XDG_CONFIG_HOME',
      'AGY_ENABLE_SHARED_SERVER',
      'AGY_CLI_EMBEDDED',
      'AGY_CLI_TOKEN_SEEDED',
      'AGY_ACCOUNT',
      'ANTIGRAVITY_APP_DATA_DIR',
      'ANTIGRAVITY_CONFIG_REL_DIR',
      'ANTIGRAVITY_GEMINI_DIR',
      'JETSKI_APP_DATA_DIR',
      'JETSKI_OAUTH_TOKEN'
    ]) {
      expect(observedEnv[key]).toBeUndefined()
    }
    expect(observedEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1')
    expect(observedEnv.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('true')
    expect(observedEnv.AGY_UNIFIED_LOGIN).toBeUndefined()
    if (process.platform !== 'win32') {
      expect(observedTokenMode).toBe(0o600)
    }
    expect(observedCopiedInstallId).toBe('device-install-id-123\n')
    expect(await readFile(installIdPath(), 'utf8')).toBe('device-install-id-123\n')
    // Private home is deleted after the read.
    await expect(lstat(observedPrivateHome)).rejects.toThrow()
  })

  it('returns refreshed token when agy updates the private token file and deletes private home', async () => {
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
      return probeResult(VALID_USAGE_STDOUT)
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

  it('cleans up private home even when runner throws and skips win32 and darwin', async () => {
    let privateHome = ''
    const runner = makeRunner(async (_a, _t, opts) => {
      privateHome = opts?.env?.HOME ?? ''
      throw new Error('process died mid-step')
    })
    await expect(
      fetchInactiveAntigravityAccountUsage(
        { id: 'acct-err', credentials: makeCredential() },
        runner,
        { usageRootDir: usageRoot }
      )
    ).rejects.toThrow('process died mid-step')
    await expect(lstat(privateHome)).rejects.toThrow()
    const skipSpy = vi.fn()
    for (const platform of ['win32', 'darwin'] as const) {
      expect(
        await fetchInactiveAntigravityAccountUsage(
          { id: `acct-${platform}`, credentials: makeCredential() },
          { ...makeRunner(skipSpy), platform },
          { usageRootDir: usageRoot }
        )
      ).toEqual({ kind: 'skipped' })
    }
    await rm(installIdPath())
    const noId = { id: 'acct-no-id', credentials: makeCredential() }
    const opts = { usageRootDir: usageRoot }
    const missingId = await fetchInactiveAntigravityAccountUsage(noId, makeRunner(skipSpy), opts)
    expect(missingId).toEqual({ kind: 'skipped' })
    expect(skipSpy).not.toHaveBeenCalled()
  })

  it('passes AGY_UNIFIED_LOGIN=1 and writes the unified token + session flag for unified credentials', async () => {
    const unifiedCred = makeCredential({ unified: true })
    let observedEnv: NodeJS.ProcessEnv = {}
    let observedFiles: string[] = []

    const runner = makeRunner(async (_args, _timeoutMs, opts) => {
      observedEnv = opts?.env ?? {}
      const cliDir = join(observedEnv.HOME ?? '', '.gemini', 'antigravity-cli')
      observedFiles = [
        await readFile(join(cliDir, 'antigravity-oauth-token-unified'), 'utf8'),
        await readFile(join(cliDir, 'antigravity-oauth-token-unified-session'), 'utf8')
      ]
      return probeResult(VALID_USAGE_STDOUT)
    }, '1.5.32')
    runner.env = { ...runner.env, AGY_UNIFIED_LOGIN: '0' }

    const result = await fetchInactiveAntigravityAccountUsage(
      { id: 'acct-unified', credentials: unifiedCred },
      runner,
      { usageRootDir: usageRoot, now: () => 1_700_000_000_000 }
    )

    expect(result.kind).toBe('ok')
    expect(observedEnv.AGY_UNIFIED_LOGIN).toBe('1')
    expect(observedFiles).toEqual([unifiedCred, ''])
  })
})
