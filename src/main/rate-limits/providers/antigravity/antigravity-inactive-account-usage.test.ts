import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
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
      AGY_UNIFIED_LOGIN: '0',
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
    expect(observedEnv.AGY_UNIFIED_LOGIN).toBe('1')
    expect(observedEnv.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('true')
    if (process.platform !== 'win32') {
      expect(observedTokenMode).toBe(0o600)
    }
    expect(observedCopiedInstallId).toBe('device-install-id-123\n')
    expect(await readFile(installIdPath(), 'utf8')).toBe('device-install-id-123\n')
    // Private home is deleted after the read.
    await expect(lstat(observedPrivateHome)).rejects.toThrow()
  })

  it('hands off the renewed login before deleting the private home', async () => {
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

    let saved = false
    const result = await fetchInactiveAntigravityAccountUsage(
      { id: 'acct-b', credentials: oldCred },
      runner,
      {
        usageRootDir: usageRoot,
        saveRenewal: async (input) => {
          await stat(privateHome)
          saved = input.refreshedCredentials === newCred
        }
      }
    )

    expect(result.kind).toBe('ok')
    expect(saved).toBe(true)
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
})

describe.skipIf(process.platform === 'win32')('saved account probes', () => {
  async function setup() {
    const { harness, credential } =
      await import('../../../antigravity/accounts/native-account-test-fixtures')
    const { AntigravityAccountService } =
      await import('../../../antigravity/accounts/native-account-service')
    const { createAntigravityAccountUsageRecorderForService } =
      await import('./antigravity-account-usage')
    const h = harness(credential('a'))
    const a = (await h.service.addCurrentAccount()).activeAccountId!
    h.setNative(credential('b', 2))
    const b = (await h.service.addCurrentAccount()).activeAccountId!
    const readForImport = vi.fn(async () => null)
    const service = new AntigravityAccountService(
      h.store,
      { ...h.backend, readForImport },
      Date.now,
      undefined,
      () => true,
      tempDir
    )
    await service.selectAccount(a)
    const recorder = createAntigravityAccountUsageRecorderForService(service)
    const target = { runtime: 'host' as const, wslDistro: null }
    const { antigravityProfileAppDataDir, antigravityProfileDir } =
      await import('../../../antigravity/profiles/antigravity-profile-paths')
    const file = join(
      antigravityProfileAppDataDir(antigravityProfileDir(tempDir, a)),
      'antigravity-oauth-token'
    )
    const accounts = (await recorder.readInactiveCandidates!(target)).accounts
    const probe = (
      run: HostAntigravityRunner['run'],
      account = accounts.find((row) => row.id === a)!
    ) =>
      fetchInactiveAntigravityAccountUsage(account, makeRunner(run), {
        usageRootDir: usageRoot,
        saveRenewal: async (input) => {
          await recorder.recordInactiveReadings!(target, [input])
        }
      })
    return { a, b, h, service, recorder, target, file, accounts, probe, readForImport }
  }

  it('keeps a rotating renewal in its folder after a switch', async () => {
    const { b, service, probe, file } = await setup()
    const renewed = makeCredential({
      id_token_email: 'A@example.invalid',
      token: { access_token: 'new', refresh_token: 'rotated' }
    })
    await probe(async (_args, _timeout, opts) => {
      await writeFile(
        join(opts!.env!.HOME!, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
        renewed
      )
      await service.selectAccount(b)
      return probeResult(VALID_USAGE_STDOUT)
    })
    expect(await readFile(file, 'utf8')).toBe(renewed)
  })

  it('leaves first-use import to the user when checking several saved accounts', async () => {
    const { accounts, probe, readForImport } = await setup()
    for (const account of accounts) {
      await probe(async () => probeResult(VALID_USAGE_STDOUT), account)
    }
    expect(readForImport).not.toHaveBeenCalled()
  })

  it('attributes equal-expiry folder credentials even when vault text differs', async () => {
    const { a, service, file, recorder, target } = await setup()
    await service.prepareProfile(a)
    const contents = `${await readFile(file, 'utf8')}\n`
    await writeFile(file, contents)
    const { login } = await recorder.readSnapshot(target)
    const result = await fetchInactiveAntigravityAccountUsage(
      { id: a, credentials: login!.profile!.credentials, profile: login!.profile },
      makeRunner(async (_args, _timeout, opts) => {
        expect(
          await readFile(
            join(opts!.env!.HOME!, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
            'utf8'
          )
        ).toBe(contents)
        return probeResult(VALID_USAGE_STDOUT)
      }),
      { usageRootDir: usageRoot }
    )
    if (result.kind !== 'ok') {
      throw new Error(result.kind)
    }
    expect((await recorder.finish(target, login!, result.limits))?.account?.id).toBe(a)
  })

  it('keeps the other readings when one profile disappears before the batch is saved', async () => {
    const { a, b, accounts, recorder, target, probe, h } = await setup()
    const inputs = []
    for (const account of accounts) {
      const result = await probe(async () => probeResult(VALID_USAGE_STDOUT), account)
      if (result.kind !== 'ok') {
        throw new Error(result.kind)
      }
      inputs.push({
        accountId: account.id,
        originalCredentials: account.credentials,
        profile: account.profile,
        limits: result.limits
      })
    }
    const { antigravityProfileDir } =
      await import('../../../antigravity/profiles/antigravity-profile-paths')
    await rename(antigravityProfileDir(tempDir, a), join(tempDir, 'moved'))
    await recorder.recordInactiveReadings!(target, inputs)
    expect(
      h
        .getVault()
        .accounts.filter((row) => row.usage?.length)
        .map((row) => row.id)
    ).toEqual([b])
  })

  it('reports old agy for an inactive Mac account without probing its login', async () => {
    const { recorder, b } = await setup()
    const { RateLimitService } = await import('../../service/rate-limit-service')
    const selection = await import('../../../antigravity/accounts/agy-account-selection')
    const program = await import('./antigravity-usage-host-program')
    vi.spyOn(selection, 'privateAntigravityAccountsEnabled').mockReturnValue(true)
    vi.spyOn(program, 'prepareHostAntigravityRunner').mockResolvedValue({
      ...makeRunner(async () => probeResult(''), '1.5.15'),
      platform: 'darwin'
    })
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }))
    try {
      const service = new RateLimitService()
      service.setAntigravityAccountUsageRecorder(recorder)
      await service.fetchInactiveAntigravityAccountsOnOpen()
      expect((await service.getState()).inactiveAntigravityReads).toContainEqual({
        accountId: b,
        status: 'old-agy'
      })
    } finally {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })

  it('preserves network failure classification for a saved account', async () => {
    const { probe } = await setup()
    expect(
      await probe(async () => ({ ...probeResult('', 1), proxyError: 'proxy unreachable' }))
    ).toMatchObject({ kind: 'error', limits: { usageMetadata: { failureKind: 'network' } } })
  })
})
