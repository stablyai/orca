import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { chmodSync, rmSync, mkdirSync, symlinkSync } from 'node:fs'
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

function asStore(store: ReturnType<typeof createStore>): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime-home service reads only getSettings and updateSettings, which the double implements.
  return store as unknown as Store
}

describe('CodexRuntimeHomeService async polled home resolution', () => {
  beforeEach(() => {
    setupRuntimeHomeTest()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    teardownRuntimeHomeTest()
  })

  it('prepares a participating Codex home without moving the selection or falling back if its login changes', async () => {
    const accounts = ['a', 'b'].map((id) => {
      const email = `${id}@example.test`
      const home = createManagedAuth(
        testState.userDataDir,
        id,
        createCodexAuthJson(email, id, 'fixture')
      )
      return createCodexAccountRecord(id, email, id, home)
    })
    const store = createStore(
      createSettings({
        codexManagedAccounts: accounts,
        activeCodexManagedAccountId: 'a',
        activeCodexManagedAccountIdsByRuntime: { host: 'a', wsl: {} },
        roundRobinAccounts: { codex: { enabled: true, ids: ['b'] } }
      })
    )
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const { RoundRobinLane } = await import('../../../providers/accounts/round-robin')
    const service = new CodexRuntimeHomeService(asStore(store))
    const pin = await new RoundRobinLane().start({
      provider: 'codex',
      sessionId: 'new',
      location: { executionHostId: 'local', wslDistro: null },
      launchEnv: {},
      existing: () => undefined,
      settings: store.getSettings,
      usage: () => undefined
    })
    expect(pin?.roundRobinAccountId).toBe('b')
    const launch = () =>
      service.prepareForCodexLaunchAsync(
        undefined,
        {},
        {
          roundRobinHome: { accountId: pin!.roundRobinAccountId, path: pin!.path }
        }
      )
    expect(await launch()).toBe(accounts[1]!.managedHomePath)
    createManagedAuth(
      testState.userDataDir,
      'b',
      createCodexAuthJson('other@example.test', 'other', 'fixture')
    )
    await expect(launch()).rejects.toThrow('unavailable')
    expect(service.resolveHostCodexHomePathForLaunchReadOnly()).toBe(accounts[0]!.managedHomePath)
  })

  it('refuses to launch a private pinned session if history preparation left the store junction in place', async () => {
    const email = 'pin@example.test'
    const home = createManagedAuth(
      testState.userDataDir,
      'pin',
      createCodexAuthJson(email, 'pin', 'fixture')
    )
    const store = createStore(
      createSettings({
        codexManagedAccounts: [createCodexAccountRecord('pin', email, 'pin', home)],
        codexShareHistoryAcrossAccounts: false
      })
    )
    const shared = join(testState.fakeHomeDir, '.codex', 'sessions')
    mkdirSync(shared, { recursive: true })
    symlinkSync(shared, join(home, 'sessions'), 'junction')
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))
    vi.spyOn(service, 'prepareAccountHistory').mockResolvedValueOnce()
    const launch = () =>
      service.prepareForCodexLaunchAsync(
        undefined,
        {},
        { roundRobinHome: { accountId: 'pin', path: home } }
      )
    await expect(launch()).rejects.toThrow('still linked')
    await expect(launch()).resolves.toBe(home)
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
})
