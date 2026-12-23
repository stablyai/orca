// @vitest-environment happy-dom

import { beforeEach, describe, expect, it } from 'vitest'
import { SETTINGS_STORAGE_KEY } from '../web-storage'
import { getStoredSettings } from './web-preferences-store'

describe('web preferences visual display mode migration', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('defaults to inline when no settings are stored', () => {
    expect(getStoredSettings()).toMatchObject({
      nativeChatVisualDisplayMode: 'inline',
      nativeChatInlineVisuals: true
    })
  })

  it('migrates legacy nativeChatInlineVisuals: false to off before merging defaults', () => {
    window.localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ nativeChatInlineVisuals: false })
    )

    expect(getStoredSettings()).toMatchObject({
      nativeChatVisualDisplayMode: 'off',
      nativeChatInlineVisuals: false
    })
  })

  it('reconciles browser-tab with nativeChatInlineVisuals: false to off', () => {
    window.localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        nativeChatVisualDisplayMode: 'browser-tab',
        nativeChatInlineVisuals: false
      })
    )

    expect(getStoredSettings()).toMatchObject({
      nativeChatVisualDisplayMode: 'off',
      nativeChatInlineVisuals: false
    })
  })

  it('reconciles off with nativeChatInlineVisuals: true to inline', () => {
    window.localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        nativeChatVisualDisplayMode: 'off',
        nativeChatInlineVisuals: true
      })
    )

    expect(getStoredSettings()).toMatchObject({
      nativeChatVisualDisplayMode: 'inline',
      nativeChatInlineVisuals: true
    })
  })

  it('preserves system-browser when nativeChatInlineVisuals is omitted', () => {
    window.localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        nativeChatVisualDisplayMode: 'system-browser'
      })
    )

    expect(getStoredSettings()).toMatchObject({
      nativeChatVisualDisplayMode: 'system-browser',
      nativeChatInlineVisuals: true
    })
  })
})
