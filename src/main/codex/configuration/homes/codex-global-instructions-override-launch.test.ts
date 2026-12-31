import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { validateDesktopSettingsUpdate } from '#shared/desktop-settings/desktop-settings-update-schema'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import {
  createCodexAccountRecord,
  createCodexAuthJson,
  createManagedAuth,
  createStore,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from '../../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { createSettings } from '../../../codex-accounts/runtime-home/runtime-home-settings-test-fixtures'
import type { Store } from '../../../persistence/loading-store/store'
import { Store as RealStore } from '../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  readPersistedState
} from '../../../persistence/persistence-test-harness'
import { prepareCodexPinnedLaunchHome } from '../../history/resume/codex-pinned-launch-home-preparation'
import {
  codexReplayAccount,
  codexReplayAccountMatches
} from '../../structured/launch/codex-structured-launch-account'
import { orcadCodexAccountHomes } from '../../../orcad/account-launch/orcad-codex-account-homes'
import { installWslOrcadAccountShim } from '../../../startup/wsl-startup/wsl-orcad-account-env-wiring'
import {
  getWslOrcadAccountEnvDependencies,
  installWslOrcadAccountEnvDependencies,
  prepareWslOrcadAccountEnv
} from '../../../wsl/orcad/wsl-orcad-account-env'
import {
  isCodexGlobalInstructionsOverrideError,
  verifyCodexGlobalInstructionsOverrideForLaunch
} from './codex-global-instructions-override'
import {
  syncCodexGlobalInstructionsIntoManagedHome,
  syncSystemCodexResourcesIntoManagedHome
} from './codex-home-paths'
import { createCodexRuntimeHomeLaunchPreparation } from './codex-runtime-home-launch-preparation'

vi.mock('electron', () => ({
  app: { getPath: () => testState.userDataDir, getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return { ...actual, homedir: () => testState.fakeHomeDir }
})

vi.mock('../../hooks/installation/hook-service', () => ({
  codexHookService: {
    prepareRuntimeHomeForLaunch: vi.fn(async () => ({ state: 'ok' })),
    installForLaunchPrep: vi.fn(async () => {})
  }
}))

vi.mock('../../hooks/reconciliation/codex-hook-reconcile', () => ({
  reconcileCodexHooksForLaunch: vi.fn(async () => {})
}))

vi.mock('./codex-windows-sandbox-read-grant', () => ({
  grantCodexSandboxReadOnManagedHome: vi.fn(async () => {})
}))

const OVERRIDE_V1 = 'Global block\r\nAPPROVED-0001\r\n'
const OVERRIDE_V2 = 'Global block\r\nAPPROVED-0002\r\n'

function asStore(store: ReturnType<typeof createStore>): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CodexRuntimeHomeService uses only getSettings and updateSettings.
  return store as unknown as Store
}

let persistenceDirs: string[] = []

beforeEach(() => {
  setupRuntimeHomeTest()
  vi.stubEnv('CODEX_HOME', undefined)
  vi.stubEnv('ORCA_CODEX_HOME', undefined)
  installFakeAppEnvironment({ getPath: () => testState.userDataDir })
})

afterEach(async () => {
  await closeTestStores()
  for (const dir of persistenceDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  teardownRuntimeHomeTest()
})

describe('strict AGENTS.override.md enforcement across launch, switch, reuse, and restore', () => {
  it('enforces strict override on fresh launch, account switch, prepared-launch reuse, and allows non-Codex terminals', async () => {
    const systemHome = join(testState.fakeHomeDir, '.codex')
    const homeA = createManagedAuth(
      testState.userDataDir,
      'account-a',
      createCodexAuthJson('a@synthetic.test', 'A', 'a')
    )
    const homeB = createManagedAuth(
      testState.userDataDir,
      'account-b',
      createCodexAuthJson('b@synthetic.test', 'B', 'b')
    )
    writeFileSync(join(systemHome, 'config.toml'), 'model = "global-model"\n')
    writeFileSync(join(homeB, 'config.toml'), 'model = "account-b-model"\n')

    const store = createStore(
      createSettings({
        codexShareHistoryAcrossAccounts: false,
        codexRequireGlobalInstructionsOverride: false,
        codexManagedAccounts: [
          createCodexAccountRecord('account-a', 'a@synthetic.test', 'A', homeA),
          createCodexAccountRecord('account-b', 'b@synthetic.test', 'B', homeB)
        ],
        activeCodexManagedAccountId: 'account-a',
        activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
      })
    )
    const { CodexRuntimeHomeService } = await import('../../../codex-accounts/runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))
    await service.prepareAccountHistory(homeA, { forLaunch: true })
    await service.prepareAccountHistory(homeB, { forLaunch: true })

    const launch = createCodexRuntimeHomeLaunchPreparation({
      getRuntimeHome: () => service,
      getSettings: () => store.getSettings()
    })

    // Default mode (false): missing global AGENTS.override.md does not block launch.
    await expect(launch(undefined, {}, { launchesCodex: true })).resolves.toBe(homeA)

    // Strict mode (true): missing global AGENTS.override.md blocks Codex launch, not plain/non-Codex terminals.
    store.updateSettings({ codexRequireGlobalInstructionsOverride: true })
    await expect(launch(undefined, {}, { launchesCodex: false })).resolves.toBe(homeA)
    await expect(launch(undefined, {}, { launchesCodex: true })).rejects.toSatisfy(
      (error: unknown) =>
        isCodexGlobalInstructionsOverrideError(error) && error.reason === 'missing-global-override'
    )

    // Copy-mode seed at APPROVED-0001 in A; unmanaged APPROVED-0001 in B.
    writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V1)
    syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: systemHome,
      managedHomePath: homeA
    })
    writeFileSync(join(homeB, 'AGENTS.override.md'), OVERRIDE_V1)
    await expect(launch(undefined, {}, { launchesCodex: true })).resolves.toBe(homeA)

    // Capture replay evidence at APPROVED-0001, then update global override to APPROVED-0002.
    const replayEvidence = await codexReplayAccount({ codexHome: homeA })
    writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V2)

    // Replay fence detects global AGENTS.override.md change immediately.
    expect(await codexReplayAccountMatches(replayEvidence, { codexHome: homeA })).toBe(false)

    // Prepared launch reuse refreshes stale Orca-managed copy in A atomically to APPROVED-0002.
    await expect(
      launch(undefined, {}, { launchesCodex: true, reusePreparedLaunch: true })
    ).resolves.toBe(homeA)
    expect(readFileSync(join(homeA, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V2)

    // Account switch to B (unmanaged APPROVED-0001 conflicting with APPROVED-0002) stops launch
    // before Codex starts, preserves B's file untouched, and does not rewrite B's config.toml.
    store.updateSettings({
      activeCodexManagedAccountId: 'account-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'account-b', wsl: {} }
    })
    await expect(launch(undefined, {}, { launchesCodex: true })).rejects.toSatisfy(
      (error: unknown) =>
        isCodexGlobalInstructionsOverrideError(error) && error.reason === 'account-conflict'
    )
    expect(readFileSync(join(homeB, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V1)
    expect(readFileSync(join(homeB, 'config.toml'), 'utf8')).toBe('model = "account-b-model"\n')

    // Reusing a prepared launch on conflicting account B also stops before launch.
    await expect(
      launch(undefined, {}, { launchesCodex: true, reusePreparedLaunch: true })
    ).rejects.toSatisfy(
      (error: unknown) =>
        isCodexGlobalInstructionsOverrideError(error) && error.reason === 'account-conflict'
    )
    expect(readFileSync(join(homeB, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V1)

    // Named prepared-launch reuse re-verifies live global AGENTS.override.md for both A and B.
    await expect(
      launch(
        undefined,
        {},
        {
          launchesCodex: true,
          reusePreparedLaunch: true,
          assertHome: async () => {}
        },
        { accountId: 'account-a', current: () => true }
      )
    ).resolves.toBe(homeA)
    await expect(
      launch(
        undefined,
        {},
        {
          launchesCodex: true,
          reusePreparedLaunch: true,
          assertHome: async () => {}
        },
        { accountId: 'account-b', current: () => true }
      )
    ).rejects.toSatisfy(
      (error: unknown) =>
        isCodexGlobalInstructionsOverrideError(error) && error.reason === 'account-conflict'
    )
    expect(readFileSync(join(homeB, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V1)
  })

  it('verifies and refreshes global AGENTS.override.md during session restoration (pinned launch home)', async () => {
    const systemHome = join(testState.fakeHomeDir, '.codex')
    const managedHome = join(testState.userDataDir, 'pinned-restore-home')
    const conflictHome = join(testState.userDataDir, 'pinned-conflict-home')
    mkdirSync(managedHome, { recursive: true })
    mkdirSync(conflictHome, { recursive: true })

    let strict = false
    const deps = {
      getRuntimeHome: () => ({
        prepareAccountHistoryForPinnedHome: vi.fn(async () => {})
      }),
      getSettings: () => ({
        ...getDefaultSettings(testState.fakeHomeDir),
        codexRequireGlobalInstructionsOverride: strict
      }),
      ensureSocketGuard: vi.fn()
    }

    // Default mode: missing global override does not block session restore.
    await expect(
      prepareCodexPinnedLaunchHome(deps, managedHome, systemHome)
    ).resolves.toBeUndefined()

    // Strict mode: missing global override stops session restore before hooks or history run.
    strict = true
    await expect(prepareCodexPinnedLaunchHome(deps, managedHome, systemHome)).rejects.toSatisfy(
      (error: unknown) =>
        isCodexGlobalInstructionsOverrideError(error) && error.reason === 'missing-global-override'
    )

    // Seed copy-mode APPROVED-0001 then update global to APPROVED-0002 -> restore refreshes cleanly.
    writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V1)
    await verifyCodexGlobalInstructionsOverrideForLaunch({
      managedHomePath: managedHome,
      systemHomePath: systemHome,
      preferCopy: true
    })
    writeFileSync(join(conflictHome, 'AGENTS.override.md'), OVERRIDE_V1)
    writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V2)

    await expect(
      prepareCodexPinnedLaunchHome(deps, managedHome, systemHome)
    ).resolves.toBeUndefined()
    expect(readFileSync(join(managedHome, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V2)

    // Conflicting unmanaged file in restored account home stops restore and keeps file intact.
    await expect(prepareCodexPinnedLaunchHome(deps, conflictHome, systemHome)).rejects.toSatisfy(
      (error: unknown) =>
        isCodexGlobalInstructionsOverrideError(error) && error.reason === 'account-conflict'
    )
    expect(readFileSync(join(conflictHome, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V1)
  })

  it('defaults codexRequireGlobalInstructionsOverride to false and round-trips through validation and Store persistence', () => {
    expect(getDefaultSettings(testState.fakeHomeDir).codexRequireGlobalInstructionsOverride).toBe(
      false
    )
    expect(validateDesktopSettingsUpdate({ codexRequireGlobalInstructionsOverride: true })).toEqual(
      { codexRequireGlobalInstructionsOverride: true }
    )
    expect(() =>
      validateDesktopSettingsUpdate({ codexRequireGlobalInstructionsOverride: 'yes' })
    ).toThrow(/codexRequireGlobalInstructionsOverride/)

    const dir = mkdtempSync(join(tmpdir(), 'orca-codex-override-store-'))
    persistenceDirs.push(dir)
    const dataFile = join(dir, 'state.json')
    const store = createSqliteTestStore(RealStore, { dataFile })
    expect(store.getSettings().codexRequireGlobalInstructionsOverride).toBe(false)

    store.updateSettings({ codexRequireGlobalInstructionsOverride: true })
    store.flushOrThrow()
    expect(readPersistedState(dataFile).settings.codexRequireGlobalInstructionsOverride).toBe(true)

    const reloaded = createSqliteTestStore(RealStore, { dataFile })
    expect(reloaded.getSettings().codexRequireGlobalInstructionsOverride).toBe(true)
  })

  it('resolves custom CODEX_HOME AGENTS.override.md during pinned resume with strict mode both on and off', async () => {
    const customGlobalHome = join(testState.fakeHomeDir, 'custom-codex-home')
    const managedHome = join(testState.userDataDir, 'pinned-custom-home')
    mkdirSync(customGlobalHome, { recursive: true })
    mkdirSync(managedHome, { recursive: true })
    writeFileSync(join(customGlobalHome, 'AGENTS.override.md'), OVERRIDE_V1)
    vi.stubEnv('CODEX_HOME', customGlobalHome)

    // Mirror via normal launch path (custom CODEX_HOME has override; ~/.codex does not).
    syncSystemCodexResourcesIntoManagedHome(managedHome)
    expect(readFileSync(join(managedHome, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V1)

    let strict = true
    const deps = {
      getRuntimeHome: () => ({
        prepareAccountHistoryForPinnedHome: vi.fn(async () => {})
      }),
      getSettings: () => ({
        ...getDefaultSettings(testState.fakeHomeDir),
        codexRequireGlobalInstructionsOverride: strict
      }),
      ensureSocketGuard: vi.fn()
    }

    // Strict ON: pinned resume resolves custom CODEX_HOME and succeeds.
    await expect(prepareCodexPinnedLaunchHome(deps, managedHome)).resolves.toBeUndefined()
    expect(readFileSync(join(managedHome, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V1)

    // Update custom override -> pinned resume with strict ON keeps/refreshes to V2.
    writeFileSync(join(customGlobalHome, 'AGENTS.override.md'), OVERRIDE_V2)
    await expect(prepareCodexPinnedLaunchHome(deps, managedHome)).resolves.toBeUndefined()
    expect(readFileSync(join(managedHome, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V2)

    // Strict OFF: pinned resume preserves the mirrored custom override instead of deleting it.
    strict = false
    await expect(prepareCodexPinnedLaunchHome(deps, managedHome)).resolves.toBeUndefined()
    expect(readFileSync(join(managedHome, 'AGENTS.override.md'), 'utf8')).toBe(OVERRIDE_V2)
  })

  it('threads launchesCodex through the WSL orcad account shim so non-Codex launches are not blocked', async () => {
    const observedCalls: { launchesCodex?: boolean }[] = []
    const wslHome = String.raw`\\wsl.localhost\Ubuntu\home\alice\.local\share\orca\codex-accounts\acct-wsl\home`
    const settings = {
      ...getDefaultSettings(testState.fakeHomeDir),
      codexRequireGlobalInstructionsOverride: true,
      activeCodexManagedAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'acct-wsl' } },
      codexManagedAccounts: [
        {
          ...createCodexAccountRecord('acct-wsl', 'wsl@synthetic.test', 'W', wslHome),
          managedHomeRuntime: 'wsl' as const,
          wslDistro: 'Ubuntu',
          wslLinuxHomePath: '/home/alice/.local/share/orca/codex-accounts/acct-wsl/home'
        }
      ]
    }
    const fakeRuntimeHome = {
      prepareForCodexLaunchAsync: vi.fn(
        async (_target: unknown, _env: unknown, options?: { launchesCodex?: boolean }) => {
          observedCalls.push({ launchesCodex: options?.launchesCodex })
          if (options?.launchesCodex !== false) {
            throw new Error('blocked codex override')
          }
          return wslHome
        }
      )
    }
    const fakeClaudeAuth = {
      prepareForClaudeLaunch: vi.fn(async () => ({
        configDir: '',
        envPatch: {},
        provenance: 'test',
        runtime: 'wsl' as const,
        wslDistro: 'Ubuntu'
      }))
    }
    try {
      installWslOrcadAccountShim(
        { getSettings: () => settings },
        {
          claudeRuntimeAuth: fakeClaudeAuth,
          codexRuntimeHome: fakeRuntimeHome
        }
      )
      const deps = getWslOrcadAccountEnvDependencies()
      if (!deps) {
        throw new Error('Expected WSL orcad account env dependencies to be installed')
      }
      await expect(prepareWslOrcadAccountEnv('Ubuntu', null, deps)).resolves.toMatchObject({
        CODEX_HOME: '/home/alice/.local/share/orca/codex-accounts/acct-wsl/home'
      })
      await expect(prepareWslOrcadAccountEnv('Ubuntu', 'claude', deps)).resolves.toMatchObject({
        CODEX_HOME: '/home/alice/.local/share/orca/codex-accounts/acct-wsl/home'
      })
      await expect(prepareWslOrcadAccountEnv('Ubuntu', 'codex', deps)).rejects.toThrow(
        'blocked codex override'
      )
      expect(observedCalls).toEqual([
        { launchesCodex: false },
        { launchesCodex: false },
        { launchesCodex: true }
      ])
    } finally {
      installWslOrcadAccountEnvDependencies(null)
    }
  })

  it('verifies global AGENTS.override.md for WSL orcad system-default Codex launches when CODEX_HOME is absent', async () => {
    const systemHome = join(testState.fakeHomeDir, '.codex')
    const settings = {
      ...getDefaultSettings(testState.fakeHomeDir),
      codexRequireGlobalInstructionsOverride: true
    }
    const { selectLaunchHome } = orcadCodexAccountHomes(
      () => settings,
      () => {},
      () => true
    )

    // Missing global override blocks WSL system-default Codex launch, not non-Codex launches.
    await expect(selectLaunchHome(undefined, {}, { launchesCodex: true })).rejects.toSatisfy(
      (error: unknown) =>
        isCodexGlobalInstructionsOverrideError(error) && error.reason === 'missing-global-override'
    )
    await expect(selectLaunchHome(undefined, {}, { launchesCodex: false })).resolves.toBeNull()

    // Once global AGENTS.override.md exists, WSL system-default Codex launch succeeds.
    writeFileSync(join(systemHome, 'AGENTS.override.md'), OVERRIDE_V2)
    await expect(selectLaunchHome(undefined, {}, { launchesCodex: true })).resolves.toBeNull()
  })
})
