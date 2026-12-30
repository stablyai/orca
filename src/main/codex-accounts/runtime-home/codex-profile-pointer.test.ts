import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { CODEX_PROFILE_POINTER_ENV } from '#shared/agent-accounts/codex/codex-profile-routing'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { Store } from '../../persistence/loading-store/store'
import { codexHostProfilePointerPath } from './codex-profile-pointer'
import { createSettings } from './runtime-home-settings-test-fixtures'
import {
  createCodexAccountRecord,
  createCodexAuthJson,
  createManagedAuth,
  createStore,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from './runtime-home-service-test-harness'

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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CodexRuntimeHomeService reads only getSettings and updateSettings, which the test double implements.
  return store as unknown as Store
}

describe('ORCA_CODEX_PROFILE_POINTER selection pointer contract', () => {
  beforeEach(() => {
    setupRuntimeHomeTest()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    teardownRuntimeHomeTest()
  })

  it('rewrites the host pointer file across account switches, system default, and last-account removal', async () => {
    const { CodexRuntimeHomeService } = await import('../runtime-home-service')
    const homeA = createManagedAuth(
      testState.userDataDir,
      'account-a',
      createCodexAuthJson('a@example.com', 'acct-a', 'refresh-a')
    )
    const homeB = createManagedAuth(
      testState.userDataDir,
      'account-b',
      createCodexAuthJson('b@example.com', 'acct-b', 'refresh-b')
    )
    const accountA = createCodexAccountRecord('account-a', 'a@example.com', 'acct-a', homeA)
    const accountB = createCodexAccountRecord('account-b', 'b@example.com', 'acct-b', homeB)
    const settings = createSettings({
      codexManagedAccounts: [accountA, accountB],
      activeCodexManagedAccountId: 'account-a',
      activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
    })
    const store = createStore(settings)
    const pointerPath = codexHostProfilePointerPath(testState.userDataDir)

    const service = new CodexRuntimeHomeService(asStore(store))
    await service.waitForSelectionPointer()
    expect(readFileSync(pointerPath, 'utf8')).toBe(homeA)

    store.updateSettings({
      activeCodexManagedAccountId: 'account-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'account-b', wsl: {} }
    })
    await service.syncForCurrentSelection()
    expect(readFileSync(pointerPath, 'utf8')).toBe(homeB)

    store.updateSettings({
      activeCodexManagedAccountId: null,
      activeCodexManagedAccountIdsByRuntime: { host: null, wsl: {} }
    })
    await service.syncForCurrentSelection()
    expect(readFileSync(pointerPath, 'utf8')).toBe('')

    store.updateSettings({
      codexManagedAccounts: [],
      activeCodexManagedAccountId: null,
      activeCodexManagedAccountIdsByRuntime: { host: null, wsl: {} }
    })
    await service.syncForCurrentSelection()
    expect(existsSync(pointerPath)).toBe(false)
  })

  it('exports ORCA_CODEX_PROFILE_POINTER to host terminals and strips it for WSL spawns', async () => {
    const { buildPtyHostEnv } = await import('../../pty/host-env/assembly')
    const expectedPointer = codexHostProfilePointerPath(testState.userDataDir)

    const hostEnv = buildPtyHostEnv(
      'pty-host',
      { HOME: testState.fakeHomeDir },
      {
        isPackaged: false,
        userDataPath: testState.userDataDir,
        selectedCodexHomePath: null,
        agentStatusHooksEnabled: false
      }
    )
    expect(hostEnv[CODEX_PROFILE_POINTER_ENV]).toBe(expectedPointer)

    const wslEnv = buildPtyHostEnv(
      'pty-wsl',
      { HOME: testState.fakeHomeDir, [CODEX_PROFILE_POINTER_ENV]: expectedPointer },
      {
        isPackaged: false,
        userDataPath: testState.userDataDir,
        selectedCodexHomePath: null,
        isWsl: true,
        agentStatusHooksEnabled: false
      }
    )
    expect(wslEnv[CODEX_PROFILE_POINTER_ENV]).toBeUndefined()
  })

  it('retries a failed pointer write once against the current selection without blocking switches', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { CodexRuntimeHomeService } = await import('../runtime-home-service')
    const homeA = createManagedAuth(
      testState.userDataDir,
      'account-a',
      createCodexAuthJson('a@example.com', 'acct-a', 'refresh-a')
    )
    const homeB = createManagedAuth(
      testState.userDataDir,
      'account-b',
      createCodexAuthJson('b@example.com', 'acct-b', 'refresh-b')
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
    const pointerPath = codexHostProfilePointerPath(testState.userDataDir)
    const service = new CodexRuntimeHomeService(asStore(store))
    await service.waitForSelectionPointer()
    expect(readFileSync(pointerPath, 'utf8')).toBe(homeA)

    const pointerWarnCount = () =>
      warnSpy.mock.calls.filter(([msg]) =>
        String(msg).includes('Could not update the Codex account pointer')
      ).length

    // Obstruct the pointer target with a non-empty directory so atomic rename fails transiently.
    rmSync(pointerPath, { force: true })
    mkdirSync(pointerPath, { recursive: true })
    writeFileSync(join(pointerPath, 'blocker'), 'x', 'utf8')

    store.updateSettings({
      activeCodexManagedAccountId: 'account-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'account-b', wsl: {} }
    })
    await service.syncForCurrentSelection()
    expect(pointerWarnCount()).toBe(1)

    rmSync(pointerPath, { recursive: true, force: true })
    await vi.advanceTimersByTimeAsync(1000)
    await service.waitForSelectionPointer()
    expect(readFileSync(pointerPath, 'utf8')).toBe(homeB)
    expect(pointerWarnCount()).toBe(1)

    // Persistent failures must stop after the single bounded retry.
    rmSync(pointerPath, { force: true })
    mkdirSync(pointerPath, { recursive: true })
    writeFileSync(join(pointerPath, 'blocker'), 'x', 'utf8')
    store.updateSettings({
      activeCodexManagedAccountId: 'account-a',
      activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
    })
    await service.syncForCurrentSelection()
    expect(pointerWarnCount()).toBe(2)

    await vi.advanceTimersByTimeAsync(1000)
    await service.waitForSelectionPointer()
    expect(pointerWarnCount()).toBe(3)

    await vi.advanceTimersByTimeAsync(5000)
    await service.waitForSelectionPointer()
    expect(pointerWarnCount()).toBe(3)
  })

  it('clears the selection and publishes System default when the pointer retry finds an untrusted home', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { CodexRuntimeHomeService } = await import('../runtime-home-service')
    const homeA = createManagedAuth(
      testState.userDataDir,
      'account-a',
      createCodexAuthJson('a@example.com', 'acct-a', 'refresh-a')
    )
    const homeB = createManagedAuth(
      testState.userDataDir,
      'account-b',
      createCodexAuthJson('b@example.com', 'acct-b', 'refresh-b')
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
    const pointerPath = codexHostProfilePointerPath(testState.userDataDir)
    const service = new CodexRuntimeHomeService(asStore(store))
    await service.waitForSelectionPointer()
    expect(readFileSync(pointerPath, 'utf8')).toBe(homeA)

    // Obstruct the pointer target so switching to account B fails and schedules the retry.
    rmSync(pointerPath, { force: true })
    mkdirSync(pointerPath, { recursive: true })
    writeFileSync(join(pointerPath, 'blocker'), 'x', 'utf8')

    store.updateSettings({
      activeCodexManagedAccountId: 'account-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'account-b', wsl: {} }
    })
    await service.syncForCurrentSelection()

    // Remove the obstruction and invalidate B's managed home before the retry fires.
    rmSync(pointerPath, { recursive: true, force: true })
    rmSync(homeB, { recursive: true, force: true })

    await vi.advanceTimersByTimeAsync(1000)
    await service.waitForSelectionPointer()

    expect(store.updateSettings).toHaveBeenLastCalledWith(
      {
        activeCodexManagedAccountId: null,
        activeCodexManagedAccountIdsByRuntime: { host: null, wsl: {} }
      },
      { notifyListeners: true }
    )
    expect(store.getSettings().activeCodexManagedAccountId).toBeNull()
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime?.host).toBeNull()
    expect(readFileSync(pointerPath, 'utf8')).toBe('')
  })

  it('does not publish a former account home when selection switches to an indeterminate account during retry', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { CodexRuntimeHomeService } = await import('../runtime-home-service')
    const { HostAccountSelection } = await import('./routing/host-account-selection')
    const homeA = createManagedAuth(
      testState.userDataDir,
      'account-a',
      createCodexAuthJson('a@example.com', 'acct-a', 'refresh-a')
    )
    const homeB = createManagedAuth(
      testState.userDataDir,
      'account-b',
      createCodexAuthJson('b@example.com', 'acct-b', 'refresh-b')
    )
    const homeC = createManagedAuth(
      testState.userDataDir,
      'account-c',
      createCodexAuthJson('c@example.com', 'acct-c', 'refresh-c')
    )
    const accountA = createCodexAccountRecord('account-a', 'a@example.com', 'acct-a', homeA)
    const accountB = createCodexAccountRecord('account-b', 'b@example.com', 'acct-b', homeB)
    const accountC = createCodexAccountRecord('account-c', 'c@example.com', 'acct-c', homeC)
    const store = createStore(
      createSettings({
        codexManagedAccounts: [accountA, accountB, accountC],
        activeCodexManagedAccountId: 'account-a',
        activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
      })
    )
    const pointerPath = codexHostProfilePointerPath(testState.userDataDir)
    const service = new CodexRuntimeHomeService(asStore(store))
    await service.waitForSelectionPointer()
    expect(readFileSync(pointerPath, 'utf8')).toBe(homeA)

    // Obstruct the pointer target so switching to account B fails and schedules the retry.
    rmSync(pointerPath, { force: true })
    mkdirSync(pointerPath, { recursive: true })
    writeFileSync(join(pointerPath, 'blocker'), 'x', 'utf8')

    store.updateSettings({
      activeCodexManagedAccountId: 'account-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'account-b', wsl: {} }
    })
    await service.syncForCurrentSelection()

    // Restore the pointer file to account A before the retry fires.
    rmSync(pointerPath, { recursive: true, force: true })
    writeFileSync(pointerPath, homeA, 'utf8')

    let resolveBRead!: (value: { kind: 'owned'; homePath: string }) => void
    const bReadStarted = new Promise<void>((resolve) => {
      vi.spyOn(HostAccountSelection.prototype, 'resolveHomeAsync').mockImplementation(
        () =>
          new Promise((resolveRead) => {
            resolveBRead = resolveRead
            resolve()
          })
      )
    })

    // Trigger B's retry timer and pause while its async ownership check is in flight.
    vi.advanceTimersByTime(1000)
    await bReadStarted

    // Switch to account C while its ownership read is indeterminate, so generation does not advance.
    const resolveHomeSpy = vi
      .spyOn(HostAccountSelection.prototype, 'resolveHome')
      .mockReturnValueOnce({ kind: 'indeterminate' })
    store.updateSettings({
      activeCodexManagedAccountId: 'account-c',
      activeCodexManagedAccountIdsByRuntime: { host: 'account-c', wsl: {} }
    })
    const syncCPromise = service.syncForCurrentSelection()
    resolveHomeSpy.mockRestore()

    // Finish B's pending read as owned; the stale retry must not overwrite the pointer with B.
    resolveBRead({ kind: 'owned', homePath: homeB })
    await syncCPromise
    await service.waitForSelectionPointer()
    expect(readFileSync(pointerPath, 'utf8')).toBe(homeA)

    // Once C's own retry runs, the pointer publishes C's home.
    await vi.advanceTimersByTimeAsync(1000)
    await service.waitForSelectionPointer()
    expect(readFileSync(pointerPath, 'utf8')).toBe(homeC)
  })

  it('starts managed-home cleanup during account removal before awaiting slow pointer publication', async () => {
    const { CodexAccountSelection } = await import('../account-management/codex-account-selection')
    const homeA = createManagedAuth(
      testState.userDataDir,
      'account-a',
      createCodexAuthJson('a@example.com', 'acct-a', 'refresh-a')
    )
    const accountA = createCodexAccountRecord('account-a', 'a@example.com', 'acct-a', homeA)
    const store = createStore(
      createSettings({
        codexManagedAccounts: [accountA],
        activeCodexManagedAccountId: 'account-a',
        activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
      })
    )

    let releasePointer!: () => void
    const pointerDeferred = new Promise<void>((resolve) => {
      releasePointer = resolve
    })
    const events: string[] = []

    const flushingStore = {
      ...store,
      updateSettingsAndFlush: async (
        updates: Partial<GlobalSettings>,
        options: { deriveUpdates?: (current: GlobalSettings) => Partial<GlobalSettings> } = {}
      ) => store.updateSettings({ ...updates, ...options.deriveUpdates?.(store.getSettings()) })
    }
    const selection = new CodexAccountSelection({
      store: asStore(flushingStore),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: remove() only invokes deleteAccountReadings, evictInactiveCodexCache, and refreshForCodexAccountChange on rateLimits.
      rateLimits: {
        deleteAccountReadings: vi.fn(),
        evictInactiveCodexCache: vi.fn(),
        refreshForCodexAccountChange: vi.fn(async () => {})
      } as unknown as ConstructorParameters<typeof CodexAccountSelection>[0]['rateLimits'],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: remove() only invokes syncForCurrentSelection on runtimeHome.
      runtimeHome: {
        syncForCurrentSelection: () => {
          events.push('sync-started')
          return pointerDeferred.then(() => {
            events.push('pointer-finished')
          })
        }
      } as unknown as ConstructorParameters<typeof CodexAccountSelection>[0]['runtimeHome'],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: remove() does not access configMirror.
      configMirror: {} as unknown as ConstructorParameters<
        typeof CodexAccountSelection
      >[0]['configMirror'],
      lifecycle: {},
      resolveSystemDefault: async () => ({
        hasAuth: false,
        authKind: 'none',
        email: null,
        providerAccountId: null,
        workspaceLabel: null
      }),
      readIdentityFromHostHome: () => ({
        email: null,
        providerAccountId: null,
        workspaceLabel: null,
        workspaceAccountId: null,
        chatgptUserId: null
      }),
      removeManagedHome: async () => {
        events.push('cleanup-started')
      },
      discardResetAttempts: async () => {}
    })

    let removeFinished = false
    const removePromise = selection.remove('account-a').then((state) => {
      removeFinished = true
      return state
    })

    await vi.waitFor(() => {
      expect(events).toEqual(['sync-started', 'cleanup-started'])
    })
    expect(removeFinished).toBe(false)

    releasePointer()
    const state = await removePromise
    expect(removeFinished).toBe(true)
    expect(events).toEqual(['sync-started', 'cleanup-started', 'pointer-finished'])
    expect(state.accounts).toEqual([])
  })
})
