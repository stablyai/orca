// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from 'vitest'
import { SETTINGS_STORAGE_KEY, UI_STORAGE_KEY } from '../web-storage'
import { getStoredSettings } from './web-preferences-store'

describe('web composer details default', () => {
  afterEach(() => {
    window.localStorage.clear()
  })

  it('starts on for new and existing browsers and keeps a saved opt-out', () => {
    expect(getStoredSettings().nativeChatComposerDetails).toBe(true)
    window.localStorage.clear()

    window.localStorage.setItem(UI_STORAGE_KEY, JSON.stringify({ sidebarWidth: 280 }))
    expect(getStoredSettings().nativeChatComposerDetails).toBe(true)

    window.localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ theme: 'dark', nativeChatComposerDetails: false })
    )
    expect(getStoredSettings().nativeChatComposerDetails).toBe(false)
  })
})
