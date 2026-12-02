// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from 'vitest'
import { installWebPreloadApi } from '../../web-preload-api'
import { SETTINGS_STORAGE_KEY, UI_STORAGE_KEY } from '../web-storage'
import { getStoredSettings, writeStoredSettings } from './web-preferences-store'

describe('web composer details default cohort', () => {
  afterEach(() => {
    window.localStorage.clear()
    Reflect.deleteProperty(window, 'api')
    Reflect.deleteProperty(window, '__ORCA_WEB_CLIENT__')
  })

  it('keeps a new browser off while first-run state and settings are saved', () => {
    installWebPreloadApi()
    window.localStorage.setItem(UI_STORAGE_KEY, JSON.stringify({ sidebarWidth: 280 }))
    const fresh = getStoredSettings()
    expect(fresh.nativeChatComposerDetails).toBe(false)
    writeStoredSettings({ ...fresh, theme: 'dark' })
    expect(getStoredSettings().nativeChatComposerDetails).toBe(false)
  })

  it('defaults on for an existing browser and keeps an explicit choice', () => {
    window.localStorage.setItem(UI_STORAGE_KEY, JSON.stringify({ sidebarWidth: 280 }))
    expect(getStoredSettings().nativeChatComposerDetails).toBe(true)

    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))
    expect(getStoredSettings().nativeChatComposerDetails).toBe(true)
    expect(JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}')).toMatchObject({
      nativeChatComposerDetails: true
    })

    window.localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ theme: 'dark', nativeChatComposerDetails: false })
    )
    expect(getStoredSettings().nativeChatComposerDetails).toBe(false)
  })
})
