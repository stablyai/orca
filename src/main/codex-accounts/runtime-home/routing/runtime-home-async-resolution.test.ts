import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { chmodSync, rmSync } from 'node:fs'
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
          kind: 'unavailable',
          reason: 'unreadable-for-user'
        })
        expect(store.getSettings().activeCodexManagedAccountId).toBe('account-a')
      } finally {
        chmodSync(markerA, 0o600)
      }
    }
  })

  it('escalates persistent Windows EPERM to unreadable-for-user, keeps EBUSY locked, and re-checks selection mid-retry', async () => {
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
    const { SystemCodexHomeReadError } =
      await import('../../managed-homes/host-codex-managed-home-ownership')
    let injectedError: unknown = Object.assign(new Error('EPERM'), { code: 'EPERM' })
    class InjectedRuntimeHomeService extends CodexRuntimeHomeService {
      protected override async resolveSelfContainedManagedHomeAsync(account: CodexManagedAccount) {
        if (account.id === 'account-a') {
          return {
            kind: 'indeterminate' as const,
            reason: 'temporarily-locked' as const,
            error: injectedError
          }
        }
        return super.resolveSelfContainedManagedHomeAsync(account)
      }
    }
    const service = new InjectedRuntimeHomeService(asStore(store))
    const winRetry = { platform: 'win32' as const, retries: 1, delayMs: 0, sleep: async () => {} }

    await expect(service.getMirroredHostHomePathForStatus(winRetry)).resolves.toEqual({
      kind: 'unavailable',
      reason: 'unreadable-for-user'
    })

    // Repeated Windows EPERM originating from ~/.codex must stay temporarily-locked and never escalate.
    injectedError = new SystemCodexHomeReadError(
      Object.assign(new Error('EPERM'), { code: 'EPERM' })
    )
    await expect(service.getMirroredHostHomePathForStatus(winRetry)).resolves.toEqual({
      kind: 'unavailable',
      reason: 'temporarily-locked'
    })

    injectedError = Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
    await expect(service.getMirroredHostHomePathForStatus(winRetry)).resolves.toEqual({
      kind: 'unavailable',
      reason: 'temporarily-locked'
    })

    // Switching accounts during Windows EPERM retry must resolve the newly selected account instead of stale unavailable.
    injectedError = Object.assign(new Error('EPERM'), { code: 'EPERM' })
    let switched = false
    await expect(
      service.getMirroredHostHomePathForStatus({
        ...winRetry,
        sleep: async () => {
          if (!switched) {
            switched = true
            store.updateSettings({
              activeCodexManagedAccountId: 'account-b',
              activeCodexManagedAccountIdsByRuntime: { host: 'account-b', wsl: {} }
            })
          }
        }
      })
    ).resolves.toEqual({ kind: 'ready', homePath: homeB })
  })
})
