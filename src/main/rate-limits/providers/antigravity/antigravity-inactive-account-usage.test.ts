// @orca-isolated-worker The billed-turn hold intentionally lasts until process exit.
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as agyGate from '../../../../shared/shell/launch/agents/agy-shell-function'
import {
  fetchInactiveAntigravityAccountUsage,
  isEligibleInactiveAntigravityCredential,
  sweepStaleInactiveAntigravityHomes
} from './antigravity-inactive-account-usage'
import {
  ANTIGRAVITY_USAGE_ARGS,
  ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS
} from './antigravity-usage-command'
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
  vi.spyOn(agyGate, 'agyProfileRoutingEnabled').mockReturnValue(false)
  tempDir = await mkdtemp(join(tmpdir(), 'orca-agy-inactive-'))
  realHome = join(tempDir, 'real-home')
  usageRoot = join(tempDir, 'usage-root')
  await mkdir(join(realHome, '.gemini', 'antigravity-cli'), { recursive: true, mode: 0o700 })
  await writeFile(installIdPath(), 'device-install-id-123\n', { mode: 0o600 })
})
const installIdPath = (): string => join(realHome, '.gemini', 'antigravity-cli', 'installation_id')

afterEach(async () => {
  vi.restoreAllMocks()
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
  it('obeys R1/R2/R3/R6/R9: unmodified args, private HOME + AGY_CLI_FORCE_FILE_TOKEN_STORAGE, scrubbed env, 0600 token, copied installation_id, cleanup', async () => {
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
    if (process.platform !== 'win32') {
      expect(observedTokenMode).toBe(0o600)
    }
    expect(observedCopiedInstallId).toBe('device-install-id-123\n')
    expect(await readFile(installIdPath(), 'utf8')).toBe('device-install-id-123\n')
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

  it('probes a unified business account from its own flagged slot and reads its refresh back from there', async () => {
    const oldCred = makeCredential({ auth_method: 'business', unified: true })
    const newCred = makeCredential({
      auth_method: 'business',
      unified: true,
      token: { access_token: 'access-fresh', refresh_token: 'refresh-1' }
    })
    let files: string[] = []
    let unifiedLogin: string | undefined = 'unread'
    const run: HostAntigravityRunner['run'] = async (_args, _timeoutMs, opts) => {
      const cliDir = join(opts?.env?.HOME ?? '', '.gemini', 'antigravity-cli')
      files = (await readdir(cliDir)).sort()
      unifiedLogin = opts?.env?.AGY_UNIFIED_LOGIN
      await writeFile(join(cliDir, 'antigravity-oauth-token-unified'), newCred, { mode: 0o600 })
      return probeResult(VALID_USAGE_STDOUT)
    }
    const account = { id: 'acct-unified', credentials: oldCred }
    const options = { usageRootDir: usageRoot, now: () => 1_700_000_000_000 }

    // An agy without unified sign-in would find no login in the legacy file it reads.
    const older = makeRunner(run, '1.5.29')
    expect(await fetchInactiveAntigravityAccountUsage(account, older, options)).toEqual({
      kind: 'skipped'
    })
    expect(files).toEqual([])

    const runner = makeRunner(run, '1.5.30')
    runner.env.AGY_UNIFIED_LOGIN = '0'
    const result = await fetchInactiveAntigravityAccountUsage(account, runner, options)

    expect(files).toEqual([
      'antigravity-oauth-token-unified',
      'antigravity-oauth-token-unified-session',
      'installation_id'
    ])
    expect(unifiedLogin).toBeUndefined()
    expect(result).toMatchObject({ kind: 'ok', refreshedCredentials: newCred })
  })

  it('obeys R4: skips non-Google credentials without spawning and flags interactive sign-in stderr', async () => {
    const methods = ['gemini-api-key', 'agent-platform', 'consumer', 'oauth-personal']
    const eligible = methods.map((m) =>
      isEligibleInactiveAntigravityCredential(makeCredential({ auth_method: m }))
    )
    expect([...eligible, isEligibleInactiveAntigravityCredential('x')].join()).toBe(
      'false,false,true,true,false'
    )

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
      makeRunner(async () =>
        probeResult(
          '',
          1,
          'Authentication required. Please visit the URL https://accounts.google.com/...'
        )
      ),
      { usageRootDir: usageRoot }
    )
    expect(holdResult).toEqual({ kind: 'sign-in-hold', refreshedCredentials: null })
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

  it('sweeps stale private homes', async () => {
    const orphan = join(usageRoot, 'orphan-crash-home')
    await mkdir(orphan, { recursive: true, mode: 0o700 })
    await writeFile(join(orphan, 'leftover'), 'x', { mode: 0o600 })
    await sweepStaleInactiveAntigravityHomes(usageRoot)
    await expect(lstat(orphan)).rejects.toThrow()
  })

  it('uses agy usage on 1.5.22+ runners and keeps -p /usage for older releases (#65208)', async () => {
    const observed: string[][] = []
    const run: HostAntigravityRunner['run'] = async (args) => {
      observed.push([...args])
      return probeResult(VALID_USAGE_STDOUT)
    }
    for (const [id, version] of [
      ['acct-modern', '1.5.29'],
      ['acct-legacy', '1.5.21']
    ]) {
      const result = await fetchInactiveAntigravityAccountUsage(
        { id, credentials: makeCredential() },
        makeRunner(run, version),
        { usageRootDir: usageRoot }
      )
      expect(result.kind).toBe('ok')
    }
    expect(observed).toEqual([[...ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS], [...ANTIGRAVITY_USAGE_ARGS]])
  })

  it('obeys R2: latches runtime when a billed model turn is observed', async () => {
    const stdout =
      '{"type":"result","subtype":"success","num_turns":1,"total_cost_usd":0.01,"result":"Hello!"}'
    const runSpy = vi.fn(async () => probeResult(stdout))
    const call = (id: string) =>
      fetchInactiveAntigravityAccountUsage(
        { id, credentials: makeCredential() },
        makeRunner(runSpy),
        { usageRootDir: usageRoot }
      )
    expect(await call('acct-billed')).toEqual({ kind: 'unsupported-runtime' })
    expect(await call('acct-billed-2')).toEqual({ kind: 'unsupported-runtime' })
    expect(runSpy).toHaveBeenCalledTimes(1)
  })
})
