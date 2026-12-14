// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWebKeybindingsApi } from '../keybindings/web-keybindings-api'
import { createWebSettingsApi } from './web-settings-api'
import { createWebUiApi } from './web-ui-api'

const originalUserAgentDescriptor = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')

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
  const ui = createWebUiApi({ keybindings })
  return { keybindings, settings, ui }
}

afterEach(() => {
  window.localStorage.clear()
  document.body.innerHTML = ''
  if (originalUserAgentDescriptor) {
    Object.defineProperty(window.navigator, 'userAgent', originalUserAgentDescriptor)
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
      // Recorder focus flag suppresses interception.
      ui.setShortcutRecorderFocused(true)
      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true }).defaultPrevented
      ).toBe(false)
      ui.setShortcutRecorderFocused(false)

      // DOM recorder attribute suppresses interception even without the focus flag.
      const recorderButton = document.createElement('button')
      recorderButton.setAttribute('data-shortcut-recorder-active', '')
      document.body.appendChild(recorderButton)
      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true }, recorderButton)
          .defaultPrevented
      ).toBe(false)
      recorderButton.remove()

      // IME composition events pass through untouched.
      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true, isComposing: true })
          .defaultPrevented
      ).toBe(false)
      expect(
        dispatchKey('keydown', { key: 'Process', code: 'KeyK', metaKey: true, keyCode: 229 })
          .defaultPrevented
      ).toBe(false)

      // Markdown editor owns bare Cmd+B and Cmd+K.
      ui.setMarkdownEditorFocused(true)
      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true }).defaultPrevented
      ).toBe(false)
      expect(
        dispatchKey('keydown', { key: 'b', code: 'KeyB', metaKey: true }).defaultPrevented
      ).toBe(false)
      ui.setMarkdownEditorFocused(false)

      expect(paletteCalls).not.toHaveBeenCalled()
      expect(leftSidebarCalls).not.toHaveBeenCalled()

      // Once cleared, shortcuts work again.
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

  it('honors terminalShortcutPolicy and detaches listeners after the last unsubscribe', async () => {
    const { settings, ui } = createHarness()
    const paletteCalls = vi.fn()
    const capturedActions: string[] = []
    const unsubPalette = ui.onToggleWorktreePalette(paletteCalls)
    const unsubCaptured = ui.onTerminalShortcutCaptured(({ actionId }) =>
      capturedActions.push(actionId)
    )

    try {
      ui.setTerminalInputFocused(true)

      // Default orca-first intercepts and emits terminalShortcutCaptured.
      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true }).defaultPrevented
      ).toBe(true)
      expect(paletteCalls).toHaveBeenCalledTimes(1)
      expect(capturedActions).toEqual(['worktree.palette'])

      // Switching to terminal-first lets non-allowInTerminal shortcuts pass to the terminal.
      await settings.set?.({ terminalShortcutPolicy: 'terminal-first' })
      expect(
        dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true }).defaultPrevented
      ).toBe(false)
      expect(paletteCalls).toHaveBeenCalledTimes(1)
    } finally {
      unsubPalette()
      unsubCaptured()
    }

    // After all listeners unsubscribe, keydown is no longer intercepted.
    expect(dispatchKey('keydown', { key: 'k', code: 'KeyK', metaKey: true }).defaultPrevented).toBe(
      false
    )
  })
})
