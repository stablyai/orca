import {
  codexReplayAccount,
  codexReplayAccountMatches
} from '../../../codex/structured/launch/codex-structured-launch-account'
import { CodexAccountRegistration } from '../../account-management/codex-account-registration'
import { codexAuthEpochForHome } from '../../../codex/structured/launch/codex-auth-epoch'
import { isLaunchAccountFenced } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  isCodexHomeAuthRetired,
  retireCodexAuthForHome
} from '../../../codex/structured/launch/codex-auth-retirement'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCodexHookPassRequest } from '../../../codex/hooks/installation/codex-hook-pass-worker'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  chmodSync,
  existsSync,
  rmSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync
} from 'node:fs'
import { join } from 'node:path'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type { Store } from '../../../persistence/loading-store/store'
import { createSettings } from '../runtime-home-settings-test-fixtures'
import {
  createCodexAccountRecord,
  createCodexAuthJson,
  createManagedAuth,
  createStore,
  setupRuntimeHomeTest,
  setRealHomeRoutableForTest,
  getRuntimeCodexHomePath,
  teardownRuntimeHomeTest,
  testState
} from '../runtime-home-service-test-harness'

vi.mock('electron', () => ({
  app: {
    getPath: () => testState.userDataDir
  }
}))
beforeEach(() => installFakeAppEnvironment({ getPath: () => testState.userDataDir }))

vi.mock(import('node:os'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    homedir: () => testState.fakeHomeDir
  }
})

const trustWorkerHooks = vi.hoisted((): { beforeWorkerPass: (() => void) | null } => ({
  beforeWorkerPass: null
}))

vi.mock(
  import('../../../codex/trust/project-trust/codex-project-trust-worker-client'),
  async (importOriginal) => {
    const actual = await importOriginal()
    return {
      ...actual,
      runCodexHookPassOnTrustWorker: async (
        request: Parameters<typeof runCodexHookPassRequest>[0]
      ) => {
        trustWorkerHooks.beforeWorkerPass?.()
        return runCodexHookPassRequest(request)
      }
    }
  }
)

function asStore(store: ReturnType<typeof createStore>): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime-home service reads only getSettings and updateSettings, which the double implements.
  return store as unknown as Store
}

describe('CodexRuntimeHomeService async polled home resolution', () => {
  beforeEach(() => {
    setupRuntimeHomeTest()
  })

  afterEach(() => {
    trustWorkerHooks.beforeWorkerPass = null
    vi.restoreAllMocks()
    teardownRuntimeHomeTest()
  })

  it('refreshes only a fenced home and invalidates its generation before replacing credentials', async () => {
    const a = createManagedAuth(
      testState.userDataDir,
      'A',
      createCodexAuthJson('a@synthetic.test', 'A', 'a')
    )
    const b = createManagedAuth(
      testState.userDataDir,
      'B',
      createCodexAuthJson('b@synthetic.test', 'B', 'b')
    )
    writeFileSync(join(b, 'config.toml'), 'model = "synthetic-b"\n')
    const store = createStore(
      createSettings({
        codexShareHistoryAcrossAccounts: false,
        codexManagedAccounts: [
          createCodexAccountRecord('A', 'a@synthetic.test', 'A', a),
          createCodexAccountRecord('B', 'b@synthetic.test', 'B', b)
        ],
        activeCodexManagedAccountId: 'A',
        activeCodexManagedAccountIdsByRuntime: { host: 'A', wsl: {} }
      })
    )
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))
    const systemRules = join(testState.fakeHomeDir, '.codex', 'rules')
    mkdirSync(systemRules, { recursive: true })
    mkdirSync(join(a, 'rules'), { recursive: true })
    writeFileSync(join(a, 'rules', 'default.rules'), 'synthetic-local')
    writeFileSync(join(systemRules, 'global.rules'), 'synthetic-restriction')
    await service.prepareAccountHistory(a, { forLaunch: true })
    const original = await codexReplayAccount({ codexHome: a })
    const assertHome = async (home: string | null) => {
      if (!(await codexReplayAccountMatches(original, { codexHome: home }))) {
        throw new Error('synthetic identity fence')
      }
    }
    expect(await service.prepareForCodexLaunchAsync(undefined, {}, { assertHome })).toBe(a)
    expect(readFileSync(join(a, 'rules', '_orca-global-global.rules'), 'utf8')).toBe(
      'synthetic-restriction'
    )
    expect(readFileSync(join(a, 'rules', 'default.rules'), 'utf8')).toBe('synthetic-local')
    const policyPin = await codexReplayAccount({ codexHome: a })
    writeFileSync(
      join(testState.fakeHomeDir, '.codex', 'config.toml'),
      'model = "synthetic-policy"\n'
    )
    expect(await codexReplayAccountMatches(policyPin, { codexHome: a })).toBe(false)
    const pinned = await codexReplayAccount({ codexHome: a })
    writeFileSync(
      join(a, 'replacement.json'),
      createCodexAuthJson('new@synthetic.test', 'new', 'new')
    )
    renameSync(join(a, 'replacement.json'), join(a, 'auth.json'))
    expect(codexAuthEpochForHome(a)).toBe(0)
    expect(await codexReplayAccountMatches(pinned, { codexHome: a })).toBe(false)
    store.updateSettings({
      activeCodexManagedAccountId: 'B',
      activeCodexManagedAccountIdsByRuntime: { host: 'B', wsl: {} }
    })
    const beforeB = readFileSync(join(b, 'config.toml'), 'utf8')
    await expect(service.prepareForCodexLaunchAsync(undefined, {}, { assertHome })).rejects.toThrow(
      'synthetic identity fence'
    )
    expect(readFileSync(join(b, 'config.toml'), 'utf8')).toBe(beforeB)
    const beforeImport = await codexReplayAccount({ codexHome: a })
    await expect(
      Reflect.apply(
        Reflect.get(CodexAccountRegistration.prototype, 'loginThroughStagingHome'),
        {
          dependencies: {
            managedHomes: {
              importAuthFromHome: async () => {
                expect(codexAuthEpochForHome(a)).toBe(0)
                expect(
                  await codexReplayAccountMatches(await codexReplayAccount({ codexHome: a }), {
                    codexHome: a
                  })
                ).toBe(false)
                throw new Error('synthetic import failure')
              }
            }
          }
        },
        [
          a,
          'A',
          async (staging: string) => {
            writeFileSync(join(staging, 'auth.json'), 'synthetic-replacement')
          }
        ]
      )
    ).rejects.toThrow('synthetic import failure')
    expect(codexAuthEpochForHome(a)).toBe(0)
    expect(isCodexHomeAuthRetired(a, 0)).toBe(false)
    expect(await codexReplayAccountMatches(beforeImport, { codexHome: a })).toBe(false)
    retireCodexAuthForHome(a)
    expect(isCodexHomeAuthRetired(a, 0)).toBe(true)
  })

  it('refuses unreadable replay credentials and a mirror replaced during canonical preparation', async () => {
    setRealHomeRoutableForTest(false)
    const system = join(testState.fakeHomeDir, '.codex')
    const mirror = getRuntimeCodexHomePath()
    writeFileSync(join(system, 'auth.json'), createCodexAuthJson('a@synthetic.test', 'A', 'a'))
    writeFileSync(join(system, 'config.toml'), 'model = "synthetic-a"\n')
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(createStore(createSettings())))
    await service.prepareForCodexLaunchAsync()
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      chmodSync(join(mirror, 'auth.json'), 0o000)
      try {
        const unreadable = await codexReplayAccount({ codexHome: mirror })
        expect(await codexReplayAccountMatches(unreadable, { codexHome: mirror })).toBe(false)
      } finally {
        chmodSync(join(mirror, 'auth.json'), 0o600)
      }
    }
    const original = await codexReplayAccount({ codexHome: mirror })
    const config = readFileSync(join(mirror, 'config.toml'), 'utf8')
    writeFileSync(join(system, 'auth.json'), createCodexAuthJson('b@synthetic.test', 'B', 'b'))
    writeFileSync(join(system, 'config.toml'), 'model = "synthetic-b"\n')
    await expect(
      service.prepareForCodexLaunchAsync(undefined, undefined, {
        assertHome: async (home) => {
          if (!(await codexReplayAccountMatches(original, { codexHome: home }))) {
            throw new Error('synthetic mirror fence')
          }
        }
      })
    ).rejects.toThrow('synthetic mirror fence')
    expect(readFileSync(join(mirror, 'config.toml'), 'utf8')).toBe(config)
    await service.prepareForCodexLaunchAsync()
    expect(readFileSync(join(mirror, 'config.toml'), 'utf8')).toContain('synthetic-b')
  })

  it('resolves polled rate-limit, inactive, and status homes asynchronously without sync verdict calls', async () => {
    const homeA = createManagedAuth(
      testState.userDataDir,
      'account-a',
      createCodexAuthJson('a@example.com', 'acct-a', 'a')
    )
    const homeB = createManagedAuth(
      testState.userDataDir,
      'account-b',
      createCodexAuthJson('b@example.com', 'acct-b', 'b')
    )
    const accountA = createCodexAccountRecord('account-a', 'a@example.com', 'acct-a', homeA)
    const accountB = createCodexAccountRecord('account-b', 'b@example.com', 'acct-b', homeB)
    const store = createStore(
      createSettings({
        codexManagedAccounts: [accountA, accountB],
        activeCodexManagedAccountId: 'account-a',
        activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
      })
    )
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    let syncResolutionCalls = 0
    class ObservedRuntimeHomeService extends CodexRuntimeHomeService {
      protected override resolveSelfContainedManagedHome(account: CodexManagedAccount) {
        syncResolutionCalls += 1
        return super.resolveSelfContainedManagedHome(account)
      }
    }
    const service = new ObservedRuntimeHomeService(asStore(store))
    syncResolutionCalls = 0

    await expect(service.prepareForRateLimitFetch()).resolves.toEqual({
      kind: 'ready',
      codexHomePath: homeA,
      readingAccount: { accountId: 'account-a', runtime: 'host', wslDistro: null }
    })
    await expect(service.resolveCodexManagedAccountHomeForInactiveFetch(accountB)).resolves.toEqual(
      {
        kind: 'ready',
        homePath: homeB
      }
    )
    await expect(service.getMirroredHostHomePathForStatus()).resolves.toEqual({
      kind: 'ready',
      homePath: homeA
    })
    expect(syncResolutionCalls).toBe(0)
  })

  it('skips stale rate-limit home and re-resolves status when selection changes mid-await', async () => {
    const homeA = createManagedAuth(
      testState.userDataDir,
      'account-a',
      createCodexAuthJson('a@example.com', 'acct-a', 'a')
    )
    const homeB = createManagedAuth(
      testState.userDataDir,
      'account-b',
      createCodexAuthJson('b@example.com', 'acct-b', 'b')
    )
    const accountA = createCodexAccountRecord('account-a', 'a@example.com', 'acct-a', homeA)
    const accountB = createCodexAccountRecord('account-b', 'b@example.com', 'acct-b', homeB)
    const store = createStore(
      createSettings({
        codexManagedAccounts: [accountA, accountB],
        activeCodexManagedAccountId: 'account-a',
        activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
      })
    )
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    let pauseNextRead: Promise<void> | null = null
    class PausedRuntimeHomeService extends CodexRuntimeHomeService {
      protected override async resolveSelfContainedManagedHomeAsync(account: CodexManagedAccount) {
        const result = await super.resolveSelfContainedManagedHomeAsync(account)
        const gate = pauseNextRead
        pauseNextRead = null
        if (gate) {
          await gate
        }
        return result
      }
    }
    const service = new PausedRuntimeHomeService(asStore(store))

    let releaseRateLimit!: () => void
    pauseNextRead = new Promise<void>((resolve) => {
      releaseRateLimit = resolve
    })
    const pendingRateLimit = service.prepareForRateLimitFetch()
    store.updateSettings({
      activeCodexManagedAccountId: 'account-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'account-b', wsl: {} }
    })
    releaseRateLimit()

    await expect(pendingRateLimit).resolves.toEqual({ kind: 'skip' })

    // Also verify getMirroredHostHomePathForStatus re-resolves against the new selection.
    let releaseStatus!: () => void
    pauseNextRead = new Promise<void>((resolve) => {
      releaseStatus = resolve
    })
    const pendingStatus = service.getMirroredHostHomePathForStatus()
    store.updateSettings({
      activeCodexManagedAccountId: 'account-a',
      activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
    })
    releaseStatus()

    await expect(pendingStatus).resolves.toEqual({ kind: 'ready', homePath: homeA })
  })

  it('preserves selection on indeterminate home and skips untrusted inactive home', async () => {
    const homeA = createManagedAuth(
      testState.userDataDir,
      'account-a',
      createCodexAuthJson('a@example.com', 'acct-a', 'a')
    )
    const homeB = createManagedAuth(
      testState.userDataDir,
      'account-b',
      createCodexAuthJson('b@example.com', 'acct-b', 'b')
    )
    const accountA = createCodexAccountRecord('account-a', 'a@example.com', 'acct-a', homeA)
    const accountB = createCodexAccountRecord('account-b', 'b@example.com', 'acct-b', homeB)
    const store = createStore(
      createSettings({
        codexManagedAccounts: [accountA, accountB],
        activeCodexManagedAccountId: 'account-a',
        activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
      })
    )
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))

    rmSync(join(homeB, '.orca-managed-home'), { force: true })
    await expect(service.resolveCodexManagedAccountHomeForInactiveFetch(accountB)).resolves.toEqual(
      {
        kind: 'skip'
      }
    )

    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const markerA = join(homeA, '.orca-managed-home')
      chmodSync(markerA, 0o000)
      try {
        await expect(service.prepareForRateLimitFetch()).resolves.toEqual({ kind: 'skip' })
        await expect(service.getMirroredHostHomePathForStatus()).resolves.toEqual({
          kind: 'unavailable'
        })
        expect(store.getSettings().activeCodexManagedAccountId).toBe('account-a')
      } finally {
        chmodSync(markerA, 0o600)
      }
    }
  })

  it('fences managed-home replay when ownership, sharing, selection, or auth epoch drifts mid-await', async () => {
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
    const store = createStore(
      createSettings({
        codexShareHistoryAcrossAccounts: false,
        codexManagedAccounts: [
          createCodexAccountRecord('account-a', 'a@synthetic.test', 'A', homeA),
          createCodexAccountRecord('account-b', 'b@synthetic.test', 'B', homeB)
        ],
        activeCodexManagedAccountId: 'account-a',
        activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
      })
    )
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))
    await service.prepareAccountHistory(homeA, { forLaunch: true })

    const systemRules = join(testState.fakeHomeDir, '.codex', 'rules')
    mkdirSync(systemRules, { recursive: true })
    writeFileSync(join(systemRules, 'global.rules'), 'synthetic-rule')

    const {
      codexReplayAccount: captureReplayAccount,
      codexReplayAccountMatches: replayAccountMatches
    } = await import('../../../codex/structured/launch/codex-structured-launch-account')
    const { advanceCodexAuthEpochForHome } =
      await import('../../../codex/structured/launch/codex-auth-epoch')
    const makeAssertHome = async () => {
      const evidence = await captureReplayAccount({ codexHome: homeA })
      return async (home: string | null) => {
        if (!(await replayAccountMatches(evidence, { codexHome: home }))) {
          throw new Error('synthetic identity fence')
        }
      }
    }

    // 1. Mid-await history sharing toggle fences replay before any home write.
    const assertForSharing = await makeAssertHome()
    await expect(
      service.prepareForCodexLaunchAsync(
        undefined,
        {},
        {
          reusePreparedLaunch: true,
          assertHome: async (home) => {
            await assertForSharing(home)
            store.updateSettings({ codexShareHistoryAcrossAccounts: true })
          }
        }
      )
    ).rejects.toSatisfy(isLaunchAccountFenced)
    expect(existsSync(join(homeA, 'rules', '_orca-global-global.rules'))).toBe(false)
    store.updateSettings({ codexShareHistoryAcrossAccounts: false })

    // 2. Mid-await selection switch fences replay before writing to either home.
    const assertForSwitch = await makeAssertHome()
    await expect(
      service.prepareForCodexLaunchAsync(
        undefined,
        {},
        {
          reusePreparedLaunch: true,
          assertHome: async (home) => {
            await assertForSwitch(home)
            store.updateSettings({
              activeCodexManagedAccountId: 'account-b',
              activeCodexManagedAccountIdsByRuntime: { host: 'account-b', wsl: {} }
            })
          }
        }
      )
    ).rejects.toSatisfy(isLaunchAccountFenced)
    expect(existsSync(join(homeA, 'rules', '_orca-global-global.rules'))).toBe(false)
    expect(existsSync(join(homeB, 'rules', '_orca-global-global.rules'))).toBe(false)
    store.updateSettings({
      activeCodexManagedAccountId: 'account-a',
      activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
    })

    // 3. Mid-await ownership marker loss fences replay without clearing selection.
    const markerA = join(homeA, '.orca-managed-home')
    const savedMarker = readFileSync(markerA, 'utf8')
    const assertForMarkerLoss = await makeAssertHome()
    await expect(
      service.prepareForCodexLaunchAsync(
        undefined,
        {},
        {
          reusePreparedLaunch: true,
          assertHome: async (home) => {
            await assertForMarkerLoss(home)
            rmSync(markerA)
          }
        }
      )
    ).rejects.toSatisfy(isLaunchAccountFenced)
    expect(store.getSettings().activeCodexManagedAccountId).toBe('account-a')
    expect(existsSync(join(homeA, 'rules', '_orca-global-global.rules'))).toBe(false)
    writeFileSync(markerA, savedMarker)

    // 4. Mid-await auth epoch bump fences replay before writing.
    const assertForEpoch = await makeAssertHome()
    await expect(
      service.prepareForCodexLaunchAsync(
        undefined,
        {},
        {
          reusePreparedLaunch: true,
          assertHome: async (home) => {
            await assertForEpoch(home)
            advanceCodexAuthEpochForHome(homeA)
          }
        }
      )
    ).rejects.toSatisfy(isLaunchAccountFenced)
    expect(existsSync(join(homeA, 'rules', '_orca-global-global.rules'))).toBe(false)

    // 5. Mid-await A -> null switch fences replay without falling through to system/mirror writes.
    const assertForDeselect = await makeAssertHome()
    await expect(
      service.prepareForCodexLaunchAsync(
        undefined,
        {},
        {
          reusePreparedLaunch: true,
          assertHome: async (home) => {
            await assertForDeselect(home)
            store.updateSettings({
              activeCodexManagedAccountId: null,
              activeCodexManagedAccountIdsByRuntime: { host: null, wsl: {} }
            })
          }
        }
      )
    ).rejects.toSatisfy(isLaunchAccountFenced)
    expect(existsSync(join(homeA, 'rules', '_orca-global-global.rules'))).toBe(false)
    store.updateSettings({
      activeCodexManagedAccountId: 'account-a',
      activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
    })

    // 6. Mid-await indeterminate marker preserves selection and throws unavailable error.
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const assertForIndeterminate = await makeAssertHome()
      try {
        await expect(
          service.prepareForCodexLaunchAsync(
            undefined,
            {},
            {
              reusePreparedLaunch: true,
              assertHome: async (home) => {
                await assertForIndeterminate(home)
                chmodSync(markerA, 0o000)
              }
            }
          )
        ).rejects.toThrow(/temporarily locked/i)
        expect(store.getSettings().activeCodexManagedAccountId).toBe('account-a')
        expect(existsSync(join(homeA, 'rules', '_orca-global-global.rules'))).toBe(false)
      } finally {
        chmodSync(markerA, 0o600)
      }
    }

    // 7. Stable replay after capturing fresh evidence succeeds.
    const assertForStable = await makeAssertHome()
    await expect(
      service.prepareForCodexLaunchAsync(
        undefined,
        {},
        {
          reusePreparedLaunch: true,
          assertHome: assertForStable
        }
      )
    ).resolves.toBe(homeA)
    expect(readFileSync(join(homeA, 'rules', '_orca-global-global.rules'), 'utf8')).toBe(
      'synthetic-rule'
    )
  })

  it('refuses to clear an untrusted managed account if its marker is restored mid-await', async () => {
    const homeA = createManagedAuth(
      testState.userDataDir,
      'account-a',
      createCodexAuthJson('a@synthetic.test', 'A', 'a')
    )
    const markerA = join(homeA, '.orca-managed-home')
    const savedMarker = readFileSync(markerA, 'utf8')
    const store = createStore(
      createSettings({
        realHomeRoutable: true,
        codexShareHistoryAcrossAccounts: false,
        codexManagedAccounts: [
          createCodexAccountRecord('account-a', 'a@synthetic.test', 'A', homeA)
        ],
        activeCodexManagedAccountId: 'account-a',
        activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
      })
    )
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))
    await service.prepareAccountHistory(homeA, { forLaunch: true })
    rmSync(markerA)
    const launchEnv = { HOME: testState.fakeHomeDir, USERPROFILE: testState.fakeHomeDir }

    let assertCalls = 0
    await expect(
      service.prepareForCodexLaunchAsync(undefined, launchEnv, {
        reusePreparedLaunch: true,
        assertHome: async () => {
          assertCalls += 1
          // Second assertHome runs right before clearSelfContainedManagedSelection.
          if (assertCalls === 2) {
            writeFileSync(markerA, savedMarker)
          }
        }
      })
    ).rejects.toSatisfy(isLaunchAccountFenced)
    expect(store.getSettings().activeCodexManagedAccountId).toBe('account-a')
  })

  it('resolves non-blocking read-only launch home synchronously for system default and asynchronously for managed accounts', async () => {
    const homeA = createManagedAuth(
      testState.userDataDir,
      'account-a',
      createCodexAuthJson('a@synthetic.test', 'A', 'a')
    )
    const store = createStore(
      createSettings({
        realHomeRoutable: true,
        codexManagedAccounts: [
          createCodexAccountRecord('account-a', 'a@synthetic.test', 'A', homeA)
        ],
        activeCodexManagedAccountId: null,
        activeCodexManagedAccountIdsByRuntime: { host: null, wsl: {} }
      })
    )
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))
    const launchEnv = { HOME: testState.fakeHomeDir, USERPROFILE: testState.fakeHomeDir }

    // System default stays synchronous so codexSystemDefaultHomeSelected() can read it directly.
    const systemResult = service.resolveHostCodexHomePathForLaunchReadOnlyNonBlocking(launchEnv)
    expect(systemResult).toBeNull()

    store.updateSettings({
      activeCodexManagedAccountId: 'account-a',
      activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
    })
    const managedResult = service.resolveHostCodexHomePathForLaunchReadOnlyNonBlocking(launchEnv)
    expect(managedResult).toBeInstanceOf(Promise)
    await expect(managedResult).resolves.toBe(homeA)
  })

  it('mirrors ~/.codex/config.toml into an owned managed home for read-only catalog probes and skips untrusted homes', async () => {
    const authA = createCodexAuthJson('a@synthetic.test', 'A', 'a')
    const homeA = createManagedAuth(testState.userDataDir, 'account-a', authA)
    const untrustedHome = join(testState.userDataDir, 'codex-accounts', 'account-bad', 'home')
    mkdirSync(untrustedHome, { recursive: true })
    writeFileSync(join(untrustedHome, 'config.toml'), 'model = "untouched"\n')
    mkdirSync(join(testState.fakeHomeDir, '.codex'), { recursive: true })
    writeFileSync(join(testState.fakeHomeDir, '.codex', 'config.toml'), 'model = "gpt-6.2-astra"\n')
    const store = createStore(
      createSettings({
        realHomeRoutable: true,
        codexShareHistoryAcrossAccounts: false,
        codexManagedAccounts: [
          createCodexAccountRecord('account-a', 'a@synthetic.test', 'A', homeA),
          createCodexAccountRecord('account-bad', 'bad@synthetic.test', 'Bad', untrustedHome)
        ],
        activeCodexManagedAccountId: 'account-a',
        activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
      })
    )
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))

    expect(await service.prepareHostCodexHomeForReadOnlyAppServer(homeA)).toBe(true)
    expect(readFileSync(join(homeA, 'config.toml'), 'utf8')).toContain('model = "gpt-6.2-astra"')
    expect(readFileSync(join(homeA, 'auth.json'), 'utf8')).toBe(authA)

    writeFileSync(join(testState.fakeHomeDir, '.codex', 'config.toml'), 'model = "gpt-6.3-astra"\n')
    expect(await service.prepareHostCodexHomeForReadOnlyAppServer(homeA)).toBe(true)
    expect(readFileSync(join(homeA, 'config.toml'), 'utf8')).toContain('model = "gpt-6.3-astra"')
    expect(readFileSync(join(homeA, 'auth.json'), 'utf8')).toBe(authA)

    expect(await service.prepareHostCodexHomeForReadOnlyAppServer(untrustedHome)).toBe(false)
    expect(readFileSync(join(untrustedHome, 'config.toml'), 'utf8')).toBe('model = "untouched"\n')

    // Losing ownership while queued for the trust worker must block the worker write and fail closed.
    writeFileSync(join(testState.fakeHomeDir, '.codex', 'config.toml'), 'model = "gpt-6.4-astra"\n')
    const markerA = join(homeA, '.orca-managed-home')
    trustWorkerHooks.beforeWorkerPass = () => {
      rmSync(markerA, { force: true })
    }
    expect(await service.prepareHostCodexHomeForReadOnlyAppServer(homeA)).toBe(false)
    expect(readFileSync(join(homeA, 'config.toml'), 'utf8')).toContain('model = "gpt-6.3-astra"')
    expect(readFileSync(join(homeA, 'config.toml'), 'utf8')).not.toContain('gpt-6.4-astra')
  })
})
