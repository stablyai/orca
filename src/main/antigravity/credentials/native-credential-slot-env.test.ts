import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment, type AppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  ANTIGRAVITY_DESKTOP_UNIFIED_SESSION_FILE,
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
  applyAntigravitySlotUnifiedLoginToEnv,
  envWithAntigravitySlotUnifiedLogin
} from './native-credential-slot'
import { applyActiveAntigravityUnifiedLoginEnv } from '../login/agy-login-copy-slot'
import {
  prepareAntigravityAccountForSpawnOptions,
  prepareAntigravityAccountForTerminalLaunch
} from '../accounts/native-account-launch'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../acp/antigravity-acp-launch-spec'
import { antigravityAgyOrcaAccount } from '../orca-home/antigravity-agy-orca-home'

const dirs: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('envWithAntigravitySlotUnifiedLogin', () => {
  it('sets AGY_UNIFIED_LOGIN=1 only for unified slot when unset or empty', () => {
    expect(envWithAntigravitySlotUnifiedLogin({ PATH: '/usr/bin' }, 'unified', 'darwin')).toEqual({
      PATH: '/usr/bin',
      AGY_UNIFIED_LOGIN: '1'
    })
    expect(
      envWithAntigravitySlotUnifiedLogin({ AGY_UNIFIED_LOGIN: '' }, 'unified', 'linux')
    ).toEqual({ AGY_UNIFIED_LOGIN: '1' })
    expect(
      envWithAntigravitySlotUnifiedLogin({ AGY_UNIFIED_LOGIN: '   ' }, 'unified', 'linux')
    ).toEqual({ AGY_UNIFIED_LOGIN: '1' })
  })

  it('never overrides explicit non-empty AGY_UNIFIED_LOGIN or modifies legacy slot', () => {
    for (const explicit of ['0', 'false', '1', 'true', 'on']) {
      const env = { AGY_UNIFIED_LOGIN: explicit }
      expect(envWithAntigravitySlotUnifiedLogin(env, 'unified', 'darwin')).toBe(env)
    }
    const base = { PATH: '/usr/bin' }
    expect(envWithAntigravitySlotUnifiedLogin(base, 'legacy', 'darwin')).toBe(base)
    expect(envWithAntigravitySlotUnifiedLogin(base, null, 'darwin')).toBe(base)
  })

  it('handles Windows case-insensitive AGY_UNIFIED_LOGIN keys cleanly', () => {
    const emptyVariant = { PATH: 'C:\\bin', agy_unified_login: '' }
    const updated = envWithAntigravitySlotUnifiedLogin(emptyVariant, 'unified', 'win32')
    expect(updated).toEqual({ PATH: 'C:\\bin', AGY_UNIFIED_LOGIN: '1' })
    expect('agy_unified_login' in updated).toBe(false)

    const explicitFalse = { agy_unified_login: '0' }
    expect(envWithAntigravitySlotUnifiedLogin(explicitFalse, 'unified', 'win32')).toBe(
      explicitFalse
    )
  })
})

describe('applyAntigravitySlotUnifiedLoginToEnv', () => {
  it('respects inherited explicit AGY_UNIFIED_LOGIN and strips Windows empty variants', () => {
    const overlayA: Record<string, string> = {}
    expect(
      applyAntigravitySlotUnifiedLoginToEnv(overlayA, { AGY_UNIFIED_LOGIN: '0' }, 'unified')
    ).toBe(false)
    expect(overlayA.AGY_UNIFIED_LOGIN).toBeUndefined()

    const overlayB: Record<string, string> = { agy_unified_login: '' }
    expect(
      applyAntigravitySlotUnifiedLoginToEnv(overlayB, { agy_unified_login: '' }, 'unified', 'win32')
    ).toBe(true)
    expect(overlayB).toEqual({ AGY_UNIFIED_LOGIN: '1' })
  })
})

describe('applyActiveAntigravityUnifiedLoginEnv and terminal launch env', () => {
  it('sets AGY_UNIFIED_LOGIN=1 when unified session flag is active and skips legacy or ADC launches', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-agy-slot-env-'))
    dirs.push(home)
    const cliDir = join(home, '.gemini', 'antigravity-cli')
    await mkdir(cliDir, { recursive: true })

    // Legacy (no unified flag) -> untouched.
    const legacyOverlay: Record<string, string> = {}
    expect(
      await applyActiveAntigravityUnifiedLoginEnv(
        [legacyOverlay],
        { HOME: home, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' },
        'darwin'
      )
    ).toBe(false)
    expect(legacyOverlay.AGY_UNIFIED_LOGIN).toBeUndefined()

    // File-store unified flag present -> sets AGY_UNIFIED_LOGIN=1.
    await writeFile(join(cliDir, ANTIGRAVITY_UNIFIED_SESSION_FILE), '')
    const unifiedOverlay: Record<string, string> = {}
    expect(
      await applyActiveAntigravityUnifiedLoginEnv(
        [unifiedOverlay],
        { HOME: home, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' },
        'darwin'
      )
    ).toBe(true)
    expect(unifiedOverlay.AGY_UNIFIED_LOGIN).toBe('1')

    // ADC auth ignores Google login -> untouched.
    const adcOverlay: Record<string, string> = {}
    expect(
      await applyActiveAntigravityUnifiedLoginEnv(
        [adcOverlay],
        { HOME: home, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', AGY_ADC_AUTH: '1' },
        'darwin'
      )
    ).toBe(false)
    expect(adcOverlay.AGY_UNIFIED_LOGIN).toBeUndefined()
  })

  it('sets AGY_UNIFIED_LOGIN=1 on managed agy terminal spawn envs when unified slot is active', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-agy-term-unified-'))
    dirs.push(home)
    const userData = join(home, 'user-data')
    await mkdir(join(home, '.gemini'), { recursive: true })
    await writeFile(join(home, '.gemini', ANTIGRAVITY_DESKTOP_UNIFIED_SESSION_FILE), '')
    await mkdir(join(home, '.gemini', 'antigravity-cli'), { recursive: true })
    await writeFile(join(home, '.gemini', 'antigravity-cli', ANTIGRAVITY_UNIFIED_SESSION_FILE), '')

    const environment: AppEnvironment = {
      getPath: (name) => (name === 'home' ? home : userData),
      getAppPath: () => home,
      getVersion: () => '0.0.0',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    }
    setAppEnvironment(environment)
    vi.stubEnv('AGY_UNIFIED_LOGIN', '')

    const env: Record<string, string> = { HOME: home, USERPROFILE: home }
    const separateSpawnEnv: Record<string, string> = { HOME: home, USERPROFILE: home }
    await prepareAntigravityAccountForSpawnOptions({
      launchAgent: 'antigravity',
      command: 'agy',
      isDaemonHostSpawn: false,
      env,
      spawnOptions: { env: separateSpawnEnv }
    })
    expect(env.AGY_UNIFIED_LOGIN).toBe('1')
    expect(separateSpawnEnv.AGY_UNIFIED_LOGIN).toBe('1')

    // Non-antigravity terminals remain untouched.
    const shellEnv: Record<string, string> = { HOME: home, USERPROFILE: home }
    await prepareAntigravityAccountForTerminalLaunch({
      command: 'zsh',
      env: shellEnv,
      envIsComplete: true
    })
    expect(shellEnv.AGY_UNIFIED_LOGIN).toBeUndefined()
  })

  it('sets AGY_UNIFIED_LOGIN=1 during host and Orca-home ACP account.prepare when unified slot is active', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-agy-acp-unified-'))
    dirs.push(home)
    const userData = join(home, 'user-data')
    const cliDir = join(home, '.gemini', 'antigravity-cli')
    const orcaHome = join(userData, 'antigravity-agy-chat')
    await mkdir(cliDir, { recursive: true })
    await writeFile(join(cliDir, ANTIGRAVITY_UNIFIED_SESSION_FILE), '')
    await writeFile(
      join(cliDir, 'antigravity-oauth-token-unified'),
      JSON.stringify({ token: { access_token: 'tok' }, unified: true })
    )

    const environment: AppEnvironment = {
      getPath: (name) => (name === 'home' ? home : userData),
      getAppPath: () => home,
      getVersion: () => '0.0.0',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    }
    setAppEnvironment(environment)
    vi.stubEnv('AGY_UNIFIED_LOGIN', '')

    const hostEnv: Record<string, string> = {
      HOME: home,
      USERPROFILE: home,
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1'
    }
    await ANTIGRAVITY_LAUNCH_SPEC.account.prepare(
      hostEnv,
      { method: 'oauth-personal' },
      undefined,
      'chat',
      undefined,
      undefined
    )
    expect(hostEnv.AGY_UNIFIED_LOGIN).toBe('1')

    const orcaEnv: Record<string, string> = {
      HOME: home,
      USERPROFILE: home,
      GEMINI_HOME: orcaHome,
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1'
    }
    await antigravityAgyOrcaAccount.prepare?.(orcaEnv, {
      method: 'oauth-business',
      gcpProject: 'test-project',
      gcpLocation: 'us-central1'
    })
    expect(orcaEnv.AGY_UNIFIED_LOGIN).toBe('1')

    const apiKeyEnv: Record<string, string> = {
      HOME: home,
      USERPROFILE: home,
      GEMINI_HOME: orcaHome,
      GEMINI_API_KEY: 'test-key',
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1'
    }
    await antigravityAgyOrcaAccount.prepare?.(apiKeyEnv, { method: 'gemini-api-key' })
    expect(apiKeyEnv.AGY_UNIFIED_LOGIN).toBeUndefined()
  })
})
