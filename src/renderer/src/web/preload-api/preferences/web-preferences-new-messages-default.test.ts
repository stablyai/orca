// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { nativeChatMarksNewMessages } from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { SETTINGS_STORAGE_KEY, UI_STORAGE_KEY, writeJson } from '../web-storage'
import {
  getRuntimeBackedStoredSettings,
  getStoredSettings,
  syncRuntimeBackedSettings,
  writeStoredSettings
} from './web-preferences-store'
import {
  resetUnsavedWebCohortsForTests,
  WEB_APP_RAIL_COHORT_STORAGE_KEY,
  WEB_DEFAULTS_COHORT_STORAGE_KEY,
  WEB_NEW_MESSAGES_COHORT_STORAGE_KEY
} from './web-defaults-cohort'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { webRuntimeState } from '../../runtime/client/web-runtime-session'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'

vi.mock('../../runtime/client/web-runtime-calls', () => ({
  callRuntimeResult: vi.fn(),
  callEnvironmentEnvelope: vi.fn()
}))

let setItemSpy: MockInstance<Storage['setItem']> | null = null

// Why: vi.restoreAllMocks cannot delete a spy from happy-dom's Storage proxy; mockRestore can.
function denyStorageWrites(denied: (key: string) => boolean): void {
  const setItem = window.localStorage.setItem.bind(window.localStorage)
  setItemSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementation((key, value) => {
    if (denied(key)) {
      throw new DOMException('Storage is full', 'QuotaExceededError')
    }
    setItem(key, value)
  })
}

const pairedEnvironment: StoredWebRuntimeEnvironment = {
  id: 'env-1',
  name: 'Remote Mac',
  createdAt: 1,
  updatedAt: 1,
  pairingRevision: 1,
  lastUsedAt: 1,
  runtimeId: 'rt-env-1',
  preferredEndpointId: 'ep-1',
  endpoints: [
    {
      id: 'ep-1',
      kind: 'websocket',
      label: 'Local',
      endpoint: 'ws://127.0.0.1:6801',
      deviceToken: 'tok-1',
      publicKeyB64: 'AAAA'
    }
  ]
}

describe('web mark new messages default cohort', () => {
  afterEach(() => {
    setItemSpy?.mockRestore()
    setItemSpy = null
    window.localStorage.clear()
    resetUnsavedWebCohortsForTests()
    webRuntimeState.activeEnvironment = null
    vi.mocked(callRuntimeResult).mockReset()
  })

  it('starts off for a fresh browser, survives reloads and unrelated writes, and keeps explicit opt-in', () => {
    const fresh = getStoredSettings()
    expect(fresh.nativeChatMarkNewMessages).toBe(false)
    expect(nativeChatMarksNewMessages(fresh)).toBe(false)
    expect(window.localStorage.getItem(WEB_NEW_MESSAGES_COHORT_STORAGE_KEY)).toBe('new')

    // Simulate reload after unrelated state lands before settings are written.
    resetUnsavedWebCohortsForTests()
    window.localStorage.setItem(UI_STORAGE_KEY, JSON.stringify({ sidebarWidth: 280 }))
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))
    const reloaded = getStoredSettings()
    expect(reloaded.nativeChatMarkNewMessages).toBe(false)
    expect(JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}')).toMatchObject({
      nativeChatMarkNewMessages: false
    })

    writeStoredSettings({ ...reloaded, nativeChatMarkNewMessages: true })
    resetUnsavedWebCohortsForTests()
    const optedIn = getStoredSettings()
    expect(optedIn.nativeChatMarkNewMessages).toBe(true)
    expect(nativeChatMarksNewMessages(optedIn)).toBe(true)
  })

  it('keeps Mark new messages on for existing browsers without a choice and preserves explicit opt-out', () => {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))
    expect(getStoredSettings().nativeChatMarkNewMessages).toBe(true)
    expect(JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}')).toMatchObject({
      nativeChatMarkNewMessages: true
    })

    window.localStorage.clear()
    resetUnsavedWebCohortsForTests()
    window.localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ theme: 'dark', nativeChatMarkNewMessages: false })
    )
    expect(getStoredSettings().nativeChatMarkNewMessages).toBe(false)
  })

  it.each([
    ['UI state without settings', () => writeJson(UI_STORAGE_KEY, { sidebarWidth: 280 })],
    ['malformed saved settings', () => window.localStorage.setItem(SETTINGS_STORAGE_KEY, '{bad')],
    [
      'earlier defaultsCohort v1 frozen as new',
      () => window.localStorage.setItem(WEB_DEFAULTS_COHORT_STORAGE_KEY, 'new')
    ],
    [
      'earlier appRailDefaultsCohort v1 frozen as new',
      () => {
        window.localStorage.setItem(WEB_APP_RAIL_COHORT_STORAGE_KEY, 'new')
        window.localStorage.setItem(WEB_DEFAULTS_COHORT_STORAGE_KEY, 'new')
      }
    ]
  ])('keeps Mark new messages on for an existing browser with %s', (_, seed) => {
    seed()
    expect(getStoredSettings().nativeChatMarkNewMessages).toBe(true)
    expect(window.localStorage.getItem(WEB_NEW_MESSAGES_COHORT_STORAGE_KEY)).toBe('existing')
  })

  it('keeps fresh browser off when cohort writes fail and retries once storage frees up', () => {
    denyStorageWrites((key) => key === WEB_NEW_MESSAGES_COHORT_STORAGE_KEY)
    expect(getStoredSettings().nativeChatMarkNewMessages).toBe(false)
    expect(window.localStorage.getItem(WEB_APP_RAIL_COHORT_STORAGE_KEY)).toBeNull()
    expect(window.localStorage.getItem(WEB_DEFAULTS_COHORT_STORAGE_KEY)).toBeNull()

    setItemSpy?.mockRestore()
    setItemSpy = null
    writeJson(UI_STORAGE_KEY, { sidebarWidth: 280 })
    expect(getStoredSettings().nativeChatMarkNewMessages).toBe(false)
    expect(window.localStorage.getItem(WEB_NEW_MESSAGES_COHORT_STORAGE_KEY)).toBe('new')
  })

  it('keeps existing browser on when storage writes are denied', () => {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))
    denyStorageWrites(() => true)
    expect(getStoredSettings().nativeChatMarkNewMessages).toBe(true)
    expect(window.localStorage.getItem(WEB_NEW_MESSAGES_COHORT_STORAGE_KEY)).toBeNull()
  })

  it('preserves browser-local Mark new messages across paired host settings.get and settings.update', async () => {
    webRuntimeState.activeEnvironment = pairedEnvironment
    vi.mocked(callRuntimeResult).mockResolvedValueOnce({
      settings: {
        minimaxGroupId: 'g-1',
        // Even if a host returns another chat preference, browser-local false stays off.
        nativeChatMarkNewMessages: true
      }
    })
    const hydrated = await getRuntimeBackedStoredSettings()
    expect(hydrated.nativeChatMarkNewMessages).toBe(false)

    // Subsequent unrelated host settings.update sync preserves the local false.
    vi.mocked(callRuntimeResult).mockResolvedValueOnce({
      settings: { minimaxGroupId: 'g-2' }
    })
    const synced = await syncRuntimeBackedSettings({ minimaxGroupId: 'g-2' })
    expect(synced.nativeChatMarkNewMessages).toBe(false)
  })
})
