// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as WebRuntimeCalls from '../../runtime/client/web-runtime-calls'

const { callRuntimeResult } = vi.hoisted(() => ({ callRuntimeResult: vi.fn() }))
vi.mock('../../runtime/client/web-runtime-calls', async (importOriginal) => ({
  ...(await importOriginal<typeof WebRuntimeCalls>()),
  callRuntimeResult
}))

import { getDefaultVoiceSettings } from '../../../../../shared/orca-profiles/constants'
import { webRuntimeState } from '../../runtime/client/web-runtime-session'
import { createWebKeybindingsApi } from '../keybindings/web-keybindings-api'
import {
  HOST_VOICE_STORAGE_KEY,
  SEARCH_DEFAULTS_STORAGE_KEY,
  SETTINGS_STORAGE_KEY
} from '../web-storage'
import { zcodePlanSiteOwner } from './web-zcode-plan-site'
import { createWebSettingsApi } from './web-settings-api'
import { createWebUiApi } from './web-ui-api'

const originalUserAgentDescriptor = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')
const originalMediaDevicesDescriptor = Object.getOwnPropertyDescriptor(
  globalThis.navigator,
  'mediaDevices'
)

function setUserAgent(userAgent: string): void {
  Object.defineProperty(window.navigator, 'userAgent', {
    value: userAgent,
    configurable: true
  })
}

function dispatchKey(
  type: 'keydown' | 'keyup',
  init: KeyboardEventInit & { keyCode?: number },
  target: EventTarget = window
): KeyboardEvent {
  const event = new KeyboardEvent(type, {
    bubbles: true,
    cancelable: true,
    ...init
  })
  if (init.keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { value: init.keyCode, configurable: true })
  }
  target.dispatchEvent(event)
  return event
}

function createHarness(userAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)') {
  setUserAgent(userAgent)
  const { settings } = createWebSettingsApi()
  const keybindings = createWebKeybindingsApi()
  const ui = createWebUiApi({ keybindings, settings })
  return { keybindings, settings, ui }
}

afterEach(() => {
  callRuntimeResult.mockReset()
  webRuntimeState.activeEnvironment = null
  window.localStorage.clear()
  document.body.innerHTML = ''
  if (originalUserAgentDescriptor) {
    Object.defineProperty(window.navigator, 'userAgent', originalUserAgentDescriptor)
  }
  if (originalMediaDevicesDescriptor) {
    Object.defineProperty(globalThis.navigator, 'mediaDevices', originalMediaDevicesDescriptor)
  } else {
    Reflect.deleteProperty(globalThis.navigator, 'mediaDevices')
  }
})

describe('web global UI shortcuts', () => {
  it('dispatches default global shortcuts and prevents default only when a listener is registered', () => {
    const { ui } = createHarness()
    const events: string[] = []
    const unsubs = [
      ui.onToggleWorktreePalette(() => events.push('palette')),
      ui.onToggleQuickOpen(() => events.push('quickOpen')),
      ui.onToggleLeftSidebar(() => events.push('leftSidebar')),
      ui.onJumpToWorktreeIndex((index) => events.push(`worktree:${index}`)),
      ui.onWorktreeHistoryNavigate((direction) => events.push(`history:${direction}`))
    ]

    try {
      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true }).defaultPrevented
      ).toBe(true)
      expect(
        dispatchKey('keydown', { key: 'p', code: 'KeyP', metaKey: true }).defaultPrevented
      ).toBe(true)
      expect(
        dispatchKey('keydown', { key: 'b', code: 'KeyB', metaKey: true }).defaultPrevented
      ).toBe(true)
      expect(
        dispatchKey('keydown', { key: '2', code: 'Digit2', metaKey: true }).defaultPrevented
      ).toBe(true)
      expect(
        dispatchKey('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', metaKey: true, altKey: true })
          .defaultPrevented
      ).toBe(true)

      // No listener registered for onOpenSettings -> browser keeps the keystroke.
      expect(
        dispatchKey('keydown', { key: ',', code: 'Comma', metaKey: true }).defaultPrevented
      ).toBe(false)
      // Browser-native hard reload and zoom stay unhandled in web.
      expect(
        dispatchKey('keydown', { key: 'r', code: 'KeyR', metaKey: true, shiftKey: true })
          .defaultPrevented
      ).toBe(false)
      expect(
        dispatchKey('keydown', { key: '=', code: 'Equal', metaKey: true }).defaultPrevented
      ).toBe(false)

      expect(events).toEqual(['palette', 'quickOpen', 'leftSidebar', 'worktree:1', 'history:back'])
    } finally {
      for (const unsub of unsubs) {
        unsub()
      }
    }
  })

  it('applies live keybinding overrides, double-tap bindings, and platform modifiers', async () => {
    const { keybindings, ui } = createHarness()
    const paletteCalls = vi.fn()
    const settingsCalls = vi.fn()
    const unsubs = [ui.onToggleWorktreePalette(paletteCalls), ui.onOpenSettings(settingsCalls)]

    try {
      await keybindings.setAction({ actionId: 'worktree.palette', bindings: ['Ctrl+K'] })

      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true }).defaultPrevented
      ).toBe(false)
      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', ctrlKey: true }).defaultPrevented
      ).toBe(true)
      expect(paletteCalls).toHaveBeenCalledTimes(1)

      await keybindings.setAction({ actionId: 'app.settings', bindings: ['DoubleTap+Shift'] })
      dispatchKey('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true })
      dispatchKey('keyup', { key: 'Shift', code: 'ShiftLeft', shiftKey: false })
      const secondTap = dispatchKey('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true })
      expect(secondTap.defaultPrevented).toBe(true)
      expect(settingsCalls).toHaveBeenCalledTimes(1)
    } finally {
      for (const unsub of unsubs) {
        unsub()
      }
    }

    // Windows uses Ctrl as Mod.
    window.localStorage.clear()
    const winHarness = createHarness('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')
    const winPalette = vi.fn()
    const winUnsub = winHarness.ui.onToggleWorktreePalette(winPalette)
    try {
      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', ctrlKey: true }).defaultPrevented
      ).toBe(true)
      expect(winPalette).toHaveBeenCalledTimes(1)
    } finally {
      winUnsub()
    }
  })

  it('suppresses shortcuts during recording, IME composition, and markdown editor carve-outs', () => {
    const { ui } = createHarness()
    const paletteCalls = vi.fn()
    const leftSidebarCalls = vi.fn()
    const unsubs = [
      ui.onToggleWorktreePalette(paletteCalls),
      ui.onToggleLeftSidebar(leftSidebarCalls)
    ]

    try {
      ui.setShortcutRecorderFocused(true)
      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true }).defaultPrevented
      ).toBe(false)
      ui.setShortcutRecorderFocused(false)

      const recorderButton = document.createElement('button')
      recorderButton.setAttribute('data-shortcut-recorder-active', '')
      document.body.appendChild(recorderButton)
      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true }, recorderButton)
          .defaultPrevented
      ).toBe(false)
      recorderButton.remove()

      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true, isComposing: true })
          .defaultPrevented
      ).toBe(false)
      expect(
        dispatchKey('keydown', { key: 'Process', code: 'KeyK', metaKey: true, keyCode: 229 })
          .defaultPrevented
      ).toBe(false)

      ui.setMarkdownEditorFocused(true)
      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true }).defaultPrevented
      ).toBe(false)
      expect(
        dispatchKey('keydown', { key: 'b', code: 'KeyB', metaKey: true }).defaultPrevented
      ).toBe(false)
      // Non-QWERTY layouts map logical 'b' to a non-KeyB physical code (e.g. Dvorak KeyN).
      expect(
        dispatchKey('keydown', { key: 'b', code: 'KeyN', metaKey: true }).defaultPrevented
      ).toBe(false)
      ui.setMarkdownEditorFocused(false)

      expect(paletteCalls).not.toHaveBeenCalled()
      expect(leftSidebarCalls).not.toHaveBeenCalled()

      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true }).defaultPrevented
      ).toBe(true)
      expect(paletteCalls).toHaveBeenCalledTimes(1)
    } finally {
      for (const unsub of unsubs) {
        unsub()
      }
    }
  })

  it('honors terminalShortcutPolicy with bounded settings writes and detaches on last unsubscribe', async () => {
    window.localStorage.setItem(SEARCH_DEFAULTS_STORAGE_KEY, 'done')
    window.localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ terminalShortcutPolicy: 'orca-first', terminalCustomThemes: [] })
    )
    const { settings, ui } = createHarness()
    const paletteCalls = vi.fn()
    const capturedActions: string[] = []
    const setItemSpy = vi.spyOn(window.localStorage, 'setItem')

    const unsubPalette = ui.onToggleWorktreePalette(paletteCalls)
    const unsubCaptured = ui.onTerminalShortcutCaptured(({ actionId }) =>
      capturedActions.push(actionId)
    )

    try {
      // Attaching shortcut listeners must not trigger migration writes.
      expect(setItemSpy).not.toHaveBeenCalled()

      // Reading stored settings while subscribed must remain bounded (no recursive write loop).
      settings.getSync?.()
      const settingsWritesAfterRead = setItemSpy.mock.calls.filter(
        ([key]) => key === SETTINGS_STORAGE_KEY
      ).length
      expect(settingsWritesAfterRead).toBeLessThanOrEqual(1)

      ui.setTerminalInputFocused(true)
      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true }).defaultPrevented
      ).toBe(true)
      expect(paletteCalls).toHaveBeenCalledTimes(1)
      expect(capturedActions).toEqual(['worktree.palette'])

      setItemSpy.mockClear()
      // Unawaited get() must not publish its older policy after a newer set() write.
      const pendingGet = settings.get?.()
      const pendingSet = settings.set?.({ terminalShortcutPolicy: 'terminal-first' })
      await Promise.all([pendingGet, pendingSet])
      const settingsWritesAfterSet = setItemSpy.mock.calls.filter(
        ([key]) => key === SETTINGS_STORAGE_KEY
      ).length
      expect(settingsWritesAfterSet).toBeLessThanOrEqual(4)

      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true }).defaultPrevented
      ).toBe(false)
      expect(paletteCalls).toHaveBeenCalledTimes(1)

      // A delayed cross-tab storage event carrying a stale newValue reads current storage without writing back.
      setItemSpy.mockClear()
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: SETTINGS_STORAGE_KEY,
          newValue: JSON.stringify({ terminalShortcutPolicy: 'orca-first' })
        })
      )
      expect(setItemSpy).not.toHaveBeenCalled()
      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true }).defaultPrevented
      ).toBe(false)

      // When current storage reflects another tab's write, the storage event refreshes cached policy without writing back.
      window.localStorage.setItem(
        SETTINGS_STORAGE_KEY,
        JSON.stringify({ terminalShortcutPolicy: 'orca-first' })
      )
      setItemSpy.mockClear()
      window.dispatchEvent(new StorageEvent('storage', { key: SETTINGS_STORAGE_KEY }))
      expect(setItemSpy).not.toHaveBeenCalled()
      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true }).defaultPrevented
      ).toBe(true)
      expect(paletteCalls).toHaveBeenCalledTimes(2)
    } finally {
      setItemSpy.mockRestore()
      unsubPalette()
      unsubCaptured()
    }

    expect(dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true }).defaultPrevented).toBe(
      false
    )
  })

  it('uses effective host-followed voice settings for dictation toggle shortcuts', async () => {
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn() },
      configurable: true
    })
    window.localStorage.setItem(SEARCH_DEFAULTS_STORAGE_KEY, 'done')
    window.localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        voice: {
          enabled: false,
          dictationMode: 'toggle',
          dictationHoldToRecord: false,
          sttModel: ''
        }
      })
    )
    webRuntimeState.activeEnvironment = {
      id: 'env-voice-test',
      name: 'Voice Host',
      createdAt: 0,
      updatedAt: 0,
      lastUsedAt: 0,
      runtimeId: 'runtime-voice-test',
      preferredEndpointId: 'ep-1',
      endpoints: [
        {
          id: 'ep-1',
          kind: 'websocket',
          label: 'Local',
          endpoint: 'wss://example.invalid',
          deviceToken: 'token',
          publicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
        }
      ]
    }
    const { settings, ui } = createHarness()
    const dictationCalls = vi.fn()
    const unsub = ui.onDictationKeyDown(dictationCalls)

    try {
      expect(
        dispatchKey('keydown', { key: 'e', code: 'KeyE', metaKey: true }).defaultPrevented
      ).toBe(false)

      callRuntimeResult.mockResolvedValueOnce({
        settings: { voice: { enabled: true, sttModel: 'whisper-large' } }
      })
      await settings.get?.()

      expect(
        dispatchKey('keydown', { key: 'e', code: 'KeyE', metaKey: true }).defaultPrevented
      ).toBe(true)
      expect(dictationCalls).toHaveBeenCalledTimes(1)

      // Cross-tab host disable must not be reversed by a subsequent local disable in this tab.
      const toggleVoice = {
        ...getDefaultVoiceSettings(),
        dictationMode: 'toggle' as const,
        dictationHoldToRecord: false
      }
      const hostAOwner = zcodePlanSiteOwner(webRuntimeState.activeEnvironment)!
      window.localStorage.setItem(HOST_VOICE_STORAGE_KEY, JSON.stringify({ [hostAOwner]: false }))
      window.localStorage.setItem(
        SETTINGS_STORAGE_KEY,
        JSON.stringify({ voice: { ...toggleVoice, enabled: false } })
      )
      window.dispatchEvent(new StorageEvent('storage', { key: HOST_VOICE_STORAGE_KEY }))
      expect(
        dispatchKey('keydown', { key: 'e', code: 'KeyE', metaKey: true }).defaultPrevented
      ).toBe(false)
      await settings.set?.({ voice: { ...toggleVoice, enabled: false } })
      expect(
        dispatchKey('keydown', { key: 'e', code: 'KeyE', metaKey: true }).defaultPrevented
      ).toBe(false)
      expect(dictationCalls).toHaveBeenCalledTimes(1)

      // Re-enable on host A, then switch pairing to host B: handoff must immediately invalidate host A's dictation state.
      callRuntimeResult.mockResolvedValueOnce({
        settings: { voice: { enabled: true, sttModel: 'whisper-large' } }
      })
      await settings.get?.()
      expect(
        dispatchKey('keydown', { key: 'e', code: 'KeyE', metaKey: true }).defaultPrevented
      ).toBe(true)
      expect(dictationCalls).toHaveBeenCalledTimes(2)

      const hostB = {
        ...webRuntimeState.activeEnvironment,
        id: 'env-voice-test-b',
        name: 'Voice Host B',
        runtimeId: 'runtime-voice-test-b'
      }
      webRuntimeState.activeEnvironment = hostB
      expect(
        dispatchKey('keydown', { key: 'e', code: 'KeyE', metaKey: true }).defaultPrevented
      ).toBe(false)

      // Another tab still paired to host A writing settings must not enable dictation for host B.
      window.localStorage.setItem(HOST_VOICE_STORAGE_KEY, JSON.stringify({ [hostAOwner]: true }))
      window.localStorage.setItem(
        SETTINGS_STORAGE_KEY,
        JSON.stringify({ voice: { ...toggleVoice, enabled: true } })
      )
      window.dispatchEvent(new StorageEvent('storage', { key: SETTINGS_STORAGE_KEY }))
      expect(
        dispatchKey('keydown', { key: 'e', code: 'KeyE', metaKey: true }).defaultPrevented
      ).toBe(false)

      // Local settings.set must not enable dictation while host B disables voice.
      callRuntimeResult.mockResolvedValueOnce({
        settings: { voice: { enabled: false, sttModel: '' } }
      })
      await settings.get?.()
      await settings.set?.({ voice: { ...toggleVoice, enabled: true } })
      expect(
        dispatchKey('keydown', { key: 'e', code: 'KeyE', metaKey: true }).defaultPrevented
      ).toBe(false)
      expect(dictationCalls).toHaveBeenCalledTimes(2)

      // A delayed settings.get reply from host A must not overwrite host B's disabled voice state.
      webRuntimeState.activeEnvironment = {
        ...hostB,
        id: 'env-voice-test-a',
        name: 'Voice Host A',
        runtimeId: 'runtime-voice-test-a'
      }
      let resolveHostA!: (value: unknown) => void
      callRuntimeResult.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveHostA = resolve
          })
      )
      const hostAGet = settings.get?.()
      webRuntimeState.activeEnvironment = hostB
      resolveHostA({ settings: { voice: { enabled: true, sttModel: 'whisper-large' } } })
      await hostAGet

      expect(
        dispatchKey('keydown', { key: 'e', code: 'KeyE', metaKey: true }).defaultPrevented
      ).toBe(false)
      expect(dictationCalls).toHaveBeenCalledTimes(2)
    } finally {
      unsub()
    }
  })
})
