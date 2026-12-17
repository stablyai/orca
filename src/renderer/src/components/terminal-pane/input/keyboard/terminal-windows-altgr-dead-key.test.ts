// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KITTY_DISAMBIGUATE_ESCAPE_CODES } from '../../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import { shouldSuppressTerminalModifierKeyboardEvent } from './xterm-bypass-policy'
import { createTerminalWindowsAltGrDeadKeyGuard } from './terminal-windows-altgr-dead-key'

type KeyInit = KeyboardEventInit & { keyCode?: number }

const ALT_GR = { ctrlKey: true, altKey: true }

function openWindowsTerminal(options: { isWindows?: boolean; kittyKeyboardFlags?: number } = {}): {
  textarea: HTMLTextAreaElement
  sent: string[]
} {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const terminal = new Terminal({ cols: 80, rows: 24 })
  terminal.open(container)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test-only override of xterm's platform flags; the AltGr third-level path is Windows-only.
  const core = (terminal as unknown as { _core: { browser: Record<string, boolean> } })._core
  core.browser = { ...core.browser, isWindows: true, isMac: false, isLinux: false }
  const guard = createTerminalWindowsAltGrDeadKeyGuard(options.isWindows ?? true)
  const kittyKeyboardFlags = options.kittyKeyboardFlags ?? 0
  // Same order as the pane handler: the guard observes every event, modifiers stay suppressed.
  terminal.attachCustomKeyEventHandler((event) => {
    const followsDeadKey = guard.shouldBypassXterm(event, kittyKeyboardFlags)
    return !shouldSuppressTerminalModifierKeyboardEvent(event) && !followsDeadKey
  })
  const sent: string[] = []
  terminal.onData((data) => sent.push(data))
  if (!terminal.textarea) {
    throw new Error('xterm textarea was not created')
  }
  return { textarea: terminal.textarea, sent }
}

function dispatchKey(textarea: HTMLTextAreaElement, type: string, init: KeyInit): KeyboardEvent {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })
  // Why: happy-dom ignores the legacy keyCode/charCode/which init fields that xterm reads.
  const legacyCode = init.charCode ?? init.keyCode
  if (legacyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { value: legacyCode })
    Object.defineProperty(event, 'which', { value: legacyCode })
  }
  if (init.charCode !== undefined) {
    Object.defineProperty(event, 'charCode', { value: init.charCode })
  }
  textarea.dispatchEvent(event)
  return event
}

function pressAltGr(textarea: HTMLTextAreaElement): void {
  dispatchKey(textarea, 'keydown', {
    key: 'Control',
    code: 'ControlLeft',
    keyCode: 17,
    ctrlKey: true
  })
  dispatchKey(textarea, 'keydown', { key: 'AltGraph', code: 'AltRight', keyCode: 18, ...ALT_GR })
}

function releaseAltGr(textarea: HTMLTextAreaElement): void {
  dispatchKey(textarea, 'keyup', { key: 'AltGraph', code: 'AltRight', keyCode: 18 })
  dispatchKey(textarea, 'keyup', { key: 'Control', code: 'ControlLeft', keyCode: 17 })
}

// Chromium on Windows, French AZERTY: AltGr+2 is a dead tilde whose keydown reports `é` and fires no keypress.
function typeAzertyDeadTilde(textarea: HTMLTextAreaElement): void {
  pressAltGr(textarea)
  dispatchKey(textarea, 'keydown', { key: 'é', code: 'Digit2', keyCode: 50, ...ALT_GR })
  dispatchKey(textarea, 'keyup', { key: 'é', code: 'Digit2', keyCode: 50, ...ALT_GR })
  releaseAltGr(textarea)
}

// The key after a dead key commits `composed` (one or two characters). A cancelled keydown suppresses only
// the first keypress that follows it.
function typeAfterDeadKey(
  textarea: HTMLTextAreaElement,
  keydown: KeyInit,
  composed: { key: string; charCode: number }[]
): void {
  const down = dispatchKey(textarea, 'keydown', keydown)
  composed.forEach((keypress, index) => {
    if (index > 0 || !down.defaultPrevented) {
      dispatchKey(textarea, 'keypress', keypress)
    }
  })
}

describe('terminal Windows AltGr dead keys (#71037)', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: happy-dom has no canvas; xterm only calls measureText on this stub.
      { measureText: () => ({ width: 10 }) } as unknown as CanvasRenderingContext2D
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.replaceChildren()
  })

  it('sends ~/ for AZERTY AltGr+2 then /', () => {
    const { textarea, sent } = openWindowsTerminal()
    typeAzertyDeadTilde(textarea)
    typeAfterDeadKey(textarea, { key: '/', code: 'NumpadDivide', keyCode: 111 }, [
      { key: '~', charCode: 126 },
      { key: '/', charCode: 47 }
    ])
    expect(sent.join('')).toBe('~/')
  })

  it('sends the composed character when the dead key combines with the next key', () => {
    const { textarea, sent } = openWindowsTerminal()
    typeAzertyDeadTilde(textarea)
    typeAfterDeadKey(textarea, { key: 'n', code: 'KeyN', keyCode: 78 }, [
      { key: 'ñ', charCode: 241 }
    ])
    expect(sent.join('')).toBe('ñ')
  })

  it('only hands over the first key after the dead key', () => {
    const { textarea, sent } = openWindowsTerminal()
    typeAzertyDeadTilde(textarea)
    typeAfterDeadKey(textarea, { key: 'n', code: 'KeyN', keyCode: 78 }, [
      { key: 'ñ', charCode: 241 }
    ])
    typeAfterDeadKey(textarea, { key: 'a', code: 'KeyQ', keyCode: 65 }, [
      { key: 'a', charCode: 97 }
    ])
    expect(sent.join('')).toBe('ña')
  })

  it('does not hold back Backspace, arrows or Escape after a dead key or a lone AltGr tap', () => {
    const { textarea, sent } = openWindowsTerminal()
    typeAzertyDeadTilde(textarea)
    dispatchKey(textarea, 'keydown', { key: 'Backspace', code: 'Backspace', keyCode: 8 })
    pressAltGr(textarea)
    releaseAltGr(textarea)
    dispatchKey(textarea, 'keydown', { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 })
    pressAltGr(textarea)
    releaseAltGr(textarea)
    dispatchKey(textarea, 'keydown', { key: 'Backspace', code: 'Backspace', keyCode: 8 })
    typeAzertyDeadTilde(textarea)
    dispatchKey(textarea, 'keydown', { key: 'Escape', code: 'Escape', keyCode: 27 })
    expect(sent).toEqual(['\x7f', '\x1b[A', '\x7f', '\x1b'])
  })

  it('still sends a plain AltGr character once, followed by the next key', () => {
    const { textarea, sent } = openWindowsTerminal()
    pressAltGr(textarea)
    const at = dispatchKey(textarea, 'keydown', {
      key: '@',
      code: 'Digit0',
      keyCode: 48,
      ...ALT_GR
    })
    if (!at.defaultPrevented) {
      dispatchKey(textarea, 'keypress', { key: '@', charCode: 64, ...ALT_GR })
    }
    dispatchKey(textarea, 'keyup', { key: '@', code: 'Digit0', keyCode: 48, ...ALT_GR })
    releaseAltGr(textarea)
    typeAfterDeadKey(textarea, { key: 'a', code: 'KeyQ', keyCode: 65 }, [
      { key: 'a', charCode: 97 }
    ])
    expect(sent.join('')).toBe('@a')
  })

  it('leaves the next key on the keydown path outside Windows and in kitty keyboard mode', () => {
    const guard = createTerminalWindowsAltGrDeadKeyGuard(false)
    const kittyGuard = createTerminalWindowsAltGrDeadKeyGuard(true)
    const chord = { type: 'keydown', key: 'é', metaKey: false, isComposing: false, ...ALT_GR }
    const slash = {
      type: 'keydown',
      key: '/',
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      isComposing: false
    }
    guard.shouldBypassXterm(chord, 0)
    kittyGuard.shouldBypassXterm(chord, KITTY_DISAMBIGUATE_ESCAPE_CODES)
    expect(guard.shouldBypassXterm(slash, 0)).toBe(false)
    expect(kittyGuard.shouldBypassXterm(slash, KITTY_DISAMBIGUATE_ESCAPE_CODES)).toBe(false)
  })
})
