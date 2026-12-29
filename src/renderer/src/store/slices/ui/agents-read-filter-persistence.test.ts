import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { getDefaultUIState } from '../../../../../shared/orca-profiles/constants'
import { omitPairingLocalUiFields } from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import type { AppState } from '../../types'
import { createUISlice } from './create-ui-slice'
import { getStartupErrorFallbackUI } from '../../../app-shell/startup/startup-ui-hydration'
import {
  mergeHostWebUIState,
  mergeWebUIState,
  readLocalWebUIState
} from '../../../web/preload-api/preferences/web-ui-state'
import { createWebUiApi } from '../../../web/preload-api/preferences/web-ui-api'
import { UI_STORAGE_KEY } from '../../../web/preload-api/web-storage'
import type * as WebRuntimeSession from '../../../web/runtime/client/web-runtime-session'

const { callRuntimeResultMock, requireActiveEnvironmentOrNullMock } = vi.hoisted(() => ({
  callRuntimeResultMock: vi.fn(),
  requireActiveEnvironmentOrNullMock: vi.fn(() => null)
}))

vi.mock('../../../web/runtime/client/web-runtime-calls', () => ({
  callRuntimeResult: (...args: unknown[]) => callRuntimeResultMock(...args)
}))
vi.mock('../../../web/runtime/client/web-runtime-session', async (importOriginal) => {
  const actual = await importOriginal<typeof WebRuntimeSession>()
  return {
    ...actual,
    requireActiveEnvironmentOrNull: () => requireActiveEnvironmentOrNullMock()
  }
})

function createUiTestStore(setMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal('window', {
    location: { protocol: 'file:', href: 'file:///index.html' },
    api: { ui: { set: setMock } }
  })
  return createStore<AppState>()((set, get, api) => {
    const slice = {
      // Minimal sibling fields read by hydratePersistedUI.
      repos: [],
      wslMovedProjects: [],
      ...createUISlice(set, get, api)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test only invokes UI slice actions against the real UISlice plus sibling fields read by hydratePersistedUI.
    return slice as unknown as AppState
  })
}

function installFakeLocalStorage(options: { failWrites?: boolean } = {}) {
  const storage = new Map<string, string>()
  let failWrites = options.failWrites === true
  const localStorage = {
    getItem: vi.fn((key: string) => storage.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      if (failWrites) {
        throw new DOMException('Quota exceeded', 'QuotaExceededError')
      }
      storage.set(key, value)
    }),
    removeItem: vi.fn((key: string) => {
      storage.delete(key)
    }),
    clear: vi.fn(() => {
      storage.clear()
    }),
    key: vi.fn((index: number) => [...storage.keys()][index] ?? null),
    get length() {
      return storage.size
    }
  }
  vi.stubGlobal('window', {
    location: { protocol: 'http:', href: 'http://localhost:5173/' },
    localStorage
  })
  return {
    storage,
    localStorage,
    setFailWrites: (next: boolean) => {
      failWrites = next
    }
  }
}

describe('agentsReadFilter startup hydration and sync behavior', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('preserves an early toggle through startup hydration and settles for later sync updates', () => {
    const uiSet = vi.fn().mockResolvedValue(undefined)
    const store = createUiTestStore(uiSet)

    expect(store.getState().agentsReadFilter).toBe('unread')
    expect(store.getState().agentsReadFilterStartupState).toBe('pending')

    store.getState().setAgentsReadFilter('all')
    expect(store.getState().agentsReadFilter).toBe('all')
    expect(store.getState().agentsReadFilterStartupState).toBe('overridden')

    store
      .getState()
      .hydratePersistedUI({ ...getDefaultUIState(), agentsReadFilter: 'unread' }, 'startup')
    expect(store.getState().agentsReadFilter).toBe('all')
    expect(store.getState().agentsReadFilterStartupState).toBe('settled')

    store
      .getState()
      .hydratePersistedUI({ ...getDefaultUIState(), agentsReadFilter: 'unread' }, 'sync')
    expect(store.getState().agentsReadFilter).toBe('unread')
    expect(store.getState().agentsReadFilterStartupState).toBe('settled')
  })

  it('preserves initial unread or an early toggle on startup-fallback and settles', () => {
    const uiSet = vi.fn().mockResolvedValue(undefined)
    const fallbackUI = getStartupErrorFallbackUI(false)
    expect(fallbackUI).not.toBeNull()

    const untouched = createUiTestStore(uiSet)
    untouched.getState().hydratePersistedUI(fallbackUI!, 'startup-fallback')
    expect(untouched.getState().agentsReadFilter).toBe('unread')
    expect(untouched.getState().agentsReadFilterStartupState).toBe('settled')

    const toggled = createUiTestStore(uiSet)
    toggled.getState().setAgentsReadFilter('all')
    toggled.getState().hydratePersistedUI(fallbackUI!, 'startup-fallback')
    expect(toggled.getState().agentsReadFilter).toBe('all')
    expect(toggled.getState().agentsReadFilterStartupState).toBe('settled')
  })

  it('accepts an authoritative sync between an early choice and startup completion without letting stale startup revert it', () => {
    const uiSet = vi.fn().mockResolvedValue(undefined)
    const store = createUiTestStore(uiSet)

    store.getState().setAgentsReadFilter('all')
    expect(store.getState().agentsReadFilter).toBe('all')
    expect(store.getState().agentsReadFilterStartupState).toBe('overridden')

    // Authoritative sync arrives before startup resolves: accept it, keep startup state overridden.
    store
      .getState()
      .hydratePersistedUI({ ...getDefaultUIState(), agentsReadFilter: 'unread' }, 'sync')
    expect(store.getState().agentsReadFilter).toBe('unread')
    expect(store.getState().agentsReadFilterStartupState).toBe('overridden')

    // Stale startup payload arrives afterward: preserve the synced filter and settle.
    store
      .getState()
      .hydratePersistedUI({ ...getDefaultUIState(), agentsReadFilter: 'all' }, 'startup')
    expect(store.getState().agentsReadFilter).toBe('unread')
    expect(store.getState().agentsReadFilterStartupState).toBe('settled')
  })

  it('handles rapid flip-back, rejected persistence, recovery, and leaves unrelated status filter untouched', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const uiSet = vi.fn().mockResolvedValue(undefined)
    const store = createUiTestStore(uiSet)

    // Initialize unrelated status filter cleanly before arming the read-filter write rejection.
    store.getState().setActivityInboxStatusFilter('attention')
    await Promise.resolve()
    expect(consoleError).not.toHaveBeenCalled()

    uiSet.mockRejectedValueOnce(new Error('disk full'))
    store.getState().setAgentsReadFilter('all')
    expect(store.getState().agentsReadFilter).toBe('all')
    store.getState().setAgentsReadFilter('unread')
    await Promise.resolve()

    expect(uiSet).toHaveBeenNthCalledWith(2, { agentsReadFilter: 'all' })
    expect(uiSet).toHaveBeenNthCalledWith(3, { agentsReadFilter: 'unread' })
    expect(consoleError).toHaveBeenCalledTimes(1)
    expect(consoleError).toHaveBeenCalledWith(expect.objectContaining({ message: 'disk full' }))
    expect(store.getState().agentsReadFilter).toBe('unread')
    expect(store.getState().activityInboxStatusFilter).toBe('attention')

    // Startup preserves the settled-in-flight choice, then a later sync reconciles cleanly.
    store.getState().hydratePersistedUI(
      {
        ...getDefaultUIState(),
        agentsReadFilter: 'all',
        activityInboxStatusFilter: 'attention'
      },
      'startup'
    )
    expect(store.getState().agentsReadFilter).toBe('unread')
    expect(store.getState().agentsReadFilterStartupState).toBe('settled')

    store.getState().hydratePersistedUI(
      {
        ...getDefaultUIState(),
        agentsReadFilter: 'all',
        activityInboxStatusFilter: 'attention'
      },
      'sync'
    )
    expect(store.getState().agentsReadFilter).toBe('all')
    expect(store.getState().activityInboxStatusFilter).toBe('attention')
  })
})

describe('web UI agentsReadFilter one-time default and storage boundaries', () => {
  beforeEach(() => {
    callRuntimeResultMock.mockReset()
    requireActiveEnvironmentOrNullMock.mockReturnValue(null)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('migrates raw unstamped legacy web storage on read without writing, preserves unrelated keys, and persists stamp on explicit All', async () => {
    const { storage, localStorage } = installFakeLocalStorage()
    const rawLegacy = JSON.stringify({ agentsReadFilter: 'all', sidebarOpen: false })
    storage.set(UI_STORAGE_KEY, rawLegacy)

    const projected = readLocalWebUIState()
    expect(projected.agentsReadFilter).toBe('unread')
    expect(projected._agentsReadFilterDefaultedToUnread).toBe(true)
    expect(projected.sidebarOpen).toBe(false)
    // Read path must not write to UI localStorage.
    expect(localStorage.setItem).not.toHaveBeenCalledWith(UI_STORAGE_KEY, expect.anything())
    expect(storage.get(UI_STORAGE_KEY)).toBe(rawLegacy)

    // Callback projection path matches both unstamped and stamped raw inputs.
    const callbackUnstamped = readLocalWebUIState((project) =>
      project({ agentsReadFilter: 'all', sidebarOpen: false })
    )
    expect(callbackUnstamped.agentsReadFilter).toBe('unread')
    expect(callbackUnstamped._agentsReadFilterDefaultedToUnread).toBe(true)

    const callbackStamped = readLocalWebUIState((project) =>
      project({
        agentsReadFilter: 'all',
        _agentsReadFilterDefaultedToUnread: true,
        sidebarOpen: false
      })
    )
    expect(callbackStamped.agentsReadFilter).toBe('all')
    expect(callbackStamped._agentsReadFilterDefaultedToUnread).toBe(true)
    expect(callbackStamped.sidebarOpen).toBe(false)

    // Offline explicit All writes both filter and stamp and survives reload.
    callRuntimeResultMock.mockRejectedValue(new Error('offline'))
    const webUiApi = createWebUiApi()
    await webUiApi.set({ agentsReadFilter: 'all' })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads back JSON just persisted by createWebUiApi().set().
    const persistedRaw = JSON.parse(storage.get(UI_STORAGE_KEY) ?? '{}') as PersistedUIState
    expect(persistedRaw.agentsReadFilter).toBe('all')
    expect(persistedRaw._agentsReadFilterDefaultedToUnread).toBe(true)
    expect(persistedRaw.sidebarOpen).toBe(false)

    const reloaded = readLocalWebUIState()
    expect(reloaded.agentsReadFilter).toBe('all')
    expect(reloaded._agentsReadFilterDefaultedToUnread).toBe(true)
  })

  it('omits pairing-local read filter fields for older hosts and pins local web values across host merges', () => {
    const hostUpdates = omitPairingLocalUiFields({
      agentsReadFilter: 'all',
      _agentsReadFilterDefaultedToUnread: true,
      sidebarWidth: 320
    })
    expect(hostUpdates).toEqual({ sidebarWidth: 320 })

    const merged = mergeHostWebUIState(
      {
        ...getDefaultUIState(),
        agentsReadFilter: 'all',
        _agentsReadFilterDefaultedToUnread: true
      },
      {
        ...getDefaultUIState(),
        sidebarWidth: 340
      }
    )
    expect(merged.agentsReadFilter).toBe('all')
    expect(merged._agentsReadFilterDefaultedToUnread).toBe(true)
    expect(merged.sidebarWidth).toBe(340)
  })

  it('restores Qoder status-bar choices stripped by an older host and honors explicit local hide and clear', () => {
    const defaults = getDefaultUIState()
    const localWithQoder: PersistedUIState = {
      ...defaults,
      statusBarItems: [...defaults.statusBarItems],
      statusBarUsageFormat: { template: '', byProvider: { qoder: '{used} q' } },
      _qoderStatusBarItemPreference: true,
      _qoderStatusBarUsageFormatBackup: '{used} q'
    }
    const merged = mergeHostWebUIState(localWithQoder, {
      ...defaults,
      statusBarItems: defaults.statusBarItems.filter((item) => item !== 'qoder'),
      statusBarUsageFormat: { template: '' },
      _qoderStatusBarItemPreference: true,
      _qoderStatusBarUsageFormatBackup: '{used} q'
    })
    expect(merged.statusBarItems).toContain('qoder')
    expect(merged.statusBarUsageFormat).toEqual({
      template: '',
      byProvider: { qoder: '{used} q' }
    })
    expect(merged._qoderStatusBarItemPreference).toBe(true)
    expect(merged._qoderStatusBarUsageFormatBackup).toBe('{used} q')

    const hidden = mergeWebUIState(
      localWithQoder,
      {
        statusBarItems: defaults.statusBarItems.filter((item) => item !== 'qoder'),
        statusBarUsageFormat: { template: '' }
      },
      { explicitQoderStatusBarChoice: true }
    )
    expect(hidden.statusBarItems).not.toContain('qoder')
    expect(hidden.statusBarUsageFormat?.byProvider?.qoder).toBeUndefined()
    expect(hidden._qoderStatusBarItemPreference).toBe(false)
    expect(hidden._qoderStatusBarUsageFormatBackup).toBeUndefined()

    const restored = mergeWebUIState(
      hidden,
      {
        statusBarItems: [...hidden.statusBarItems, 'qoder'],
        statusBarUsageFormat: { template: '', byProvider: { qoder: '{remaining} r' } }
      },
      { explicitQoderStatusBarChoice: true }
    )
    expect(restored.statusBarItems).toContain('qoder')
    expect(restored._qoderStatusBarItemPreference).toBe(true)
    expect(restored._qoderStatusBarUsageFormatBackup).toBe('{remaining} r')
  })

  it('keeps explicit local Qoder choices when a legacy host omits backups or a downgraded host returns stale ones', () => {
    const defaults = getDefaultUIState()
    const localWithQoder: PersistedUIState = {
      ...defaults,
      statusBarItems: [...defaults.statusBarItems],
      statusBarUsageFormat: { template: '', byProvider: { qoder: '{used} q' } },
      _qoderStatusBarItemPreference: true,
      _qoderStatusBarUsageFormatBackup: '{used} q'
    }
    const strippedHost = {
      ...defaults,
      statusBarItems: defaults.statusBarItems.filter((item) => item !== 'qoder'),
      statusBarUsageFormat: { template: 'legacy' }
    }
    const legacyMerged = mergeHostWebUIState(localWithQoder, strippedHost)
    expect(legacyMerged.statusBarItems).toContain('qoder')
    expect(legacyMerged.statusBarUsageFormat).toEqual({
      template: 'legacy',
      byProvider: { qoder: '{used} q' }
    })
    expect(legacyMerged._qoderStatusBarItemPreference).toBe(true)
    expect(legacyMerged._qoderStatusBarUsageFormatBackup).toBe('{used} q')

    const localHidden: PersistedUIState = {
      ...defaults,
      statusBarItems: defaults.statusBarItems.filter((item) => item !== 'qoder'),
      statusBarUsageFormat: { template: '' },
      _qoderStatusBarItemPreference: false
    }
    const downgradedMerged = mergeHostWebUIState(localHidden, {
      ...strippedHost,
      statusBarUsageFormat: { template: '' },
      _qoderStatusBarItemPreference: true,
      _qoderStatusBarUsageFormatBackup: '{used} q'
    })
    expect(downgradedMerged.statusBarItems).not.toContain('qoder')
    expect(downgradedMerged.statusBarUsageFormat?.byProvider?.qoder).toBeUndefined()
    expect(downgradedMerged._qoderStatusBarItemPreference).toBe(false)
    expect(downgradedMerged._qoderStatusBarUsageFormatBackup).toBeUndefined()
  })

  it('degrades safely on missing or malformed JSON and recovers on the next successful write after quota failure', async () => {
    const { storage, localStorage, setFailWrites } = installFakeLocalStorage()

    expect(readLocalWebUIState().agentsReadFilter).toBe('unread')
    expect(localStorage.setItem).not.toHaveBeenCalledWith(UI_STORAGE_KEY, expect.anything())

    storage.set(UI_STORAGE_KEY, '{malformed')
    const fromMalformed = readLocalWebUIState()
    expect(fromMalformed.agentsReadFilter).toBe('unread')
    expect(fromMalformed._agentsReadFilterDefaultedToUnread).toBe(true)
    expect(localStorage.setItem).not.toHaveBeenCalledWith(UI_STORAGE_KEY, expect.anything())

    const webUiApi = createWebUiApi()
    setFailWrites(true)
    await expect(webUiApi.set({ agentsReadFilter: 'all' })).rejects.toThrow('Quota exceeded')

    setFailWrites(false)
    await webUiApi.set({ agentsReadFilter: 'all' })
    expect(readLocalWebUIState().agentsReadFilter).toBe('all')
    expect(readLocalWebUIState()._agentsReadFilterDefaultedToUnread).toBe(true)
  })
})
