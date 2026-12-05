// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { SETTINGS_STORAGE_KEY, UI_STORAGE_KEY } from '../web-storage'
import { getStoredSettings, writeStoredSettings } from './web-preferences-store'
import { WEB_DEFAULTS_COHORT_STORAGE_KEY } from './web-defaults-cohort'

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

describe('web app rail default cohort', () => {
  afterEach(() => {
    setItemSpy?.mockRestore()
    setItemSpy = null
    window.localStorage.clear()
  })

  it('starts App rail and Activity Center on and the sidebar Mobile item off for a new browser, and keeps turning them off', () => {
    const fresh = getStoredSettings()
    expect(fresh.experimentalAppRail).toBe(true)
    expect(fresh.experimentalActivityCenter).toBe(true)
    expect(fresh.showMobileButton).toBe(false)

    writeStoredSettings({ ...fresh, theme: 'dark' })
    const reloaded = getStoredSettings()
    expect(reloaded.experimentalAppRail).toBe(true)
    expect(reloaded.experimentalActivityCenter).toBe(true)
    expect(reloaded.showMobileButton).toBe(false)

    writeStoredSettings({
      ...reloaded,
      experimentalAppRail: false,
      experimentalActivityCenter: false
    })
    const turnedOff = getStoredSettings()
    expect(turnedOff.experimentalAppRail).toBe(false)
    expect(turnedOff.experimentalActivityCenter).toBe(false)
  })

  it('keeps the sidebar Mobile item shown for an existing browser without a saved choice', () => {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))
    expect(getStoredSettings().showMobileButton).toBe(true)
    expect(JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}')).toMatchObject({
      showMobileButton: true
    })

    window.localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ theme: 'dark', showMobileButton: false })
    )
    expect(getStoredSettings().showMobileButton).toBe(false)
  })

  it('keeps App rail and Activity Center off for an existing browser without a saved choice and keeps explicit opt-in', () => {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))
    expect(getStoredSettings()).toMatchObject({
      experimentalAppRail: false,
      experimentalActivityCenter: false
    })
    expect(JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}')).toMatchObject({
      experimentalAppRail: false,
      experimentalActivityCenter: false
    })

    window.localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ theme: 'dark', experimentalAppRail: true })
    )
    expect(getStoredSettings()).toMatchObject({
      experimentalAppRail: true,
      experimentalActivityCenter: false
    })

    window.localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ theme: 'dark', experimentalAppRail: true, experimentalActivityCenter: true })
    )
    expect(getStoredSettings().experimentalActivityCenter).toBe(true)
  })

  it('treats earlier Orca state without saved settings as an existing browser', () => {
    window.localStorage.setItem(UI_STORAGE_KEY, JSON.stringify({ sidebarWidth: 280 }))
    const settings = getStoredSettings()
    expect(settings.showMobileButton).toBe(true)
    expect(settings.experimentalAppRail).toBe(false)
    expect(settings.experimentalActivityCenter).toBe(false)
    expect(window.localStorage.getItem(WEB_DEFAULTS_COHORT_STORAGE_KEY)).toBe('existing')
  })

  it('treats malformed saved settings as an existing browser', () => {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, 'not json')
    expect(getStoredSettings().showMobileButton).toBe(true)
  })

  it('keeps a fresh browser new after first-run writes to other Orca state', () => {
    expect(getStoredSettings().showMobileButton).toBe(false)
    expect(window.localStorage.getItem(WEB_DEFAULTS_COHORT_STORAGE_KEY)).toBe('new')
    window.localStorage.setItem(UI_STORAGE_KEY, JSON.stringify({ sidebarWidth: 280 }))
    expect(getStoredSettings().showMobileButton).toBe(false)
  })

  it('still reads a fresh browser as new when the cohort write is denied', () => {
    denyStorageWrites(() => true)
    expect(getStoredSettings().showMobileButton).toBe(false)
    expect(window.localStorage.getItem(WEB_DEFAULTS_COHORT_STORAGE_KEY)).toBeNull()
  })

  it('keeps an existing browser shown when every write is denied', () => {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))
    denyStorageWrites(() => true)
    expect(getStoredSettings().showMobileButton).toBe(true)
    expect(window.localStorage.getItem(WEB_DEFAULTS_COHORT_STORAGE_KEY)).toBeNull()
  })

  it('returns readable existing settings when the migration write is denied', () => {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))
    denyStorageWrites(() => true)

    const settings = getStoredSettings()

    expect(settings.theme).toBe('dark')
    expect(settings.experimentalAppRail).toBe(false)
    expect(JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}')).toEqual({
      theme: 'dark'
    })
  })

  it('returns migrated settings when only the OSC 52 notice write is denied', () => {
    window.localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ theme: 'dark', terminalAllowOsc52Clipboard: false })
    )
    denyStorageWrites((key) => key === UI_STORAGE_KEY)

    const settings = getStoredSettings()

    expect(settings.theme).toBe('dark')
    expect(settings.experimentalAppRail).toBe(false)
    expect(window.localStorage.getItem(UI_STORAGE_KEY)).toBeNull()
  })
})
