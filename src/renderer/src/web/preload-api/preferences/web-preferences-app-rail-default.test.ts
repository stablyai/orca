// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { SETTINGS_STORAGE_KEY, UI_STORAGE_KEY, writeJson } from '../web-storage'
import { getStoredSettings, writeStoredSettings } from './web-preferences-store'
import {
  resetUnsavedWebCohortsForTests,
  WEB_APP_RAIL_COHORT_STORAGE_KEY,
  WEB_DEFAULTS_COHORT_STORAGE_KEY
} from './web-defaults-cohort'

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
    resetUnsavedWebCohortsForTests()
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

  const railAndActivity = () => {
    const { experimentalAppRail, experimentalActivityCenter } = getStoredSettings()
    return [experimentalAppRail, experimentalActivityCenter]
  }

  it('keeps App rail and Activity Center on across repeat reads of a fresh browser', () => {
    expect(railAndActivity()).toEqual([true, true])
    expect(window.localStorage.getItem(WEB_APP_RAIL_COHORT_STORAGE_KEY)).toBe('new')
    expect(window.localStorage.getItem(WEB_DEFAULTS_COHORT_STORAGE_KEY)).toBe('new')
    window.localStorage.setItem(UI_STORAGE_KEY, JSON.stringify({ sidebarWidth: 280 }))
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))
    expect(railAndActivity()).toEqual([true, true])
  })

  it.each([
    ['no saved settings', null],
    ['partial saved settings', JSON.stringify({ theme: 'dark' })]
  ])(
    'keeps App rail and Activity Center off for a browser an earlier release froze as new, with %s',
    (_, saved) => {
      window.localStorage.setItem(WEB_DEFAULTS_COHORT_STORAGE_KEY, 'new')
      if (saved) {
        window.localStorage.setItem(SETTINGS_STORAGE_KEY, saved)
      }
      expect(railAndActivity()).toEqual([false, false])
      // Its other new-cohort defaults stay as they were.
      expect(getStoredSettings().showMobileButton).toBe(false)
      expect(window.localStorage.getItem(WEB_APP_RAIL_COHORT_STORAGE_KEY)).toBe('existing')
      expect(railAndActivity()).toEqual([false, false])
    }
  )

  it('keeps an explicit App rail and Activity Center choice of a browser an earlier release froze as new', () => {
    window.localStorage.setItem(WEB_DEFAULTS_COHORT_STORAGE_KEY, 'new')
    window.localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ experimentalAppRail: true, experimentalActivityCenter: true })
    )
    expect(railAndActivity()).toEqual([true, true])
  })

  it('reads a fresh browser as fresh again when only the App rail cohort write is denied', () => {
    denyStorageWrites((key) => key === WEB_APP_RAIL_COHORT_STORAGE_KEY)
    expect(railAndActivity()).toEqual([true, true])
    expect(window.localStorage.getItem(WEB_DEFAULTS_COHORT_STORAGE_KEY)).toBeNull()
    expect(railAndActivity()).toEqual([true, true])
  })

  it.each([
    ['every write', () => true],
    ['only the App rail cohort write', (key: string) => key === WEB_APP_RAIL_COHORT_STORAGE_KEY],
    ['only the earlier cohort write', (key: string) => key === WEB_DEFAULTS_COHORT_STORAGE_KEY]
  ])(
    'keeps a fresh browser fresh when %s is denied and a first-run write lands once storage frees up',
    (_, denied) => {
      denyStorageWrites(denied)
      expect(railAndActivity()).toEqual([true, true])
      expect(getStoredSettings().showMobileButton).toBe(false)
      setItemSpy?.mockRestore()
      setItemSpy = null
      writeJson(UI_STORAGE_KEY, { sidebarWidth: 280 })
      expect(railAndActivity()).toEqual([true, true])
      expect(getStoredSettings().showMobileButton).toBe(false)
      expect(window.localStorage.getItem(WEB_APP_RAIL_COHORT_STORAGE_KEY)).toBe('new')
      expect(window.localStorage.getItem(WEB_DEFAULTS_COHORT_STORAGE_KEY)).toBe('new')
    }
  )

  it('still reads a fresh browser as new when the cohort write is denied', () => {
    denyStorageWrites(() => true)
    expect(getStoredSettings().showMobileButton).toBe(false)
    expect(railAndActivity()).toEqual([true, true])
    expect(window.localStorage.getItem(WEB_DEFAULTS_COHORT_STORAGE_KEY)).toBeNull()
  })

  it('keeps an existing browser shown when every write is denied', () => {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))
    denyStorageWrites(() => true)
    expect(getStoredSettings().showMobileButton).toBe(true)
    expect(railAndActivity()).toEqual([false, false])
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
