// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KITTY_DISAMBIGUATE_ESCAPE_CODES } from '../../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import { shouldSuppressTerminalModifierKeyboardEvent } from './xterm-bypass-policy'

type KeyInit = KeyboardEventInit & { keyCode?: number }

function openWindowsTerminal(kittyKeyboardFlags: number): {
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
  terminal.attachCustomKeyEventHandler(
    (event) => !shouldSuppressTerminalModifierKeyboardEvent(event, kittyKeyboardFlags)
  )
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

// Chromium on Windows, French AZERTY: AltGr+2 (dead tilde) then `/` commits two characters, `~` and `/`.
// A prevented keydown suppresses only the first of the keypresses that follow it.
function typeDeadTildeThenSlash(textarea: HTMLTextAreaElement): void {
  const altGr = { ctrlKey: true, altKey: true }
  dispatchKey(textarea, 'keydown', {
    key: 'Control',
    code: 'ControlLeft',
    keyCode: 17,
    ctrlKey: true
  })
  dispatchKey(textarea, 'keydown', { key: 'AltGraph', code: 'AltRight', keyCode: 18, ...altGr })
  dispatchKey(textarea, 'keydown', { key: 'é', code: 'Digit2', keyCode: 50, ...altGr })
  dispatchKey(textarea, 'keyup', { key: 'é', code: 'Digit2', keyCode: 50, ...altGr })
  dispatchKey(textarea, 'keyup', { key: 'AltGraph', code: 'AltRight', keyCode: 18 })
  dispatchKey(textarea, 'keyup', { key: 'Control', code: 'ControlLeft', keyCode: 17 })
  const slash = dispatchKey(textarea, 'keydown', { key: '/', code: 'NumpadDivide', keyCode: 111 })
  if (!slash.defaultPrevented) {
    dispatchKey(textarea, 'keypress', { key: '~', charCode: 126 })
  }
  dispatchKey(textarea, 'keypress', { key: '/', charCode: 47 })
}

describe('terminal AltGr dead keys (#71037)', () => {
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

  it('sends ~/ for AZERTY AltGr+2 then / in legacy keyboard mode', () => {
    const { textarea, sent } = openWindowsTerminal(0)
    typeDeadTildeThenSlash(textarea)
    expect(sent.join('')).toBe('~/')
  })

  it('still sends a plain AltGr character once, followed by the next key', () => {
    const { textarea, sent } = openWindowsTerminal(0)
    const altGr = { ctrlKey: true, altKey: true }
    dispatchKey(textarea, 'keydown', {
      key: 'Control',
      code: 'ControlLeft',
      keyCode: 17,
      ctrlKey: true
    })
    dispatchKey(textarea, 'keydown', { key: 'AltGraph', code: 'AltRight', keyCode: 18, ...altGr })
    const at = dispatchKey(textarea, 'keydown', { key: '@', code: 'Digit0', keyCode: 48, ...altGr })
    if (!at.defaultPrevented) {
      dispatchKey(textarea, 'keypress', { key: '@', charCode: 64, ...altGr })
    }
    dispatchKey(textarea, 'keyup', { key: '@', code: 'Digit0', keyCode: 48, ...altGr })
    dispatchKey(textarea, 'keyup', { key: 'AltGraph', code: 'AltRight', keyCode: 18 })
    dispatchKey(textarea, 'keyup', { key: 'Control', code: 'ControlLeft', keyCode: 17 })
    const a = dispatchKey(textarea, 'keydown', { key: 'a', code: 'KeyQ', keyCode: 65 })
    if (!a.defaultPrevented) {
      dispatchKey(textarea, 'keypress', { key: 'a', charCode: 97 })
    }
    expect(sent.join('')).toBe('@a')
  })

  it('still keeps AltGraph keydowns from xterm while kitty keyboard mode is on', () => {
    const altGraphDown = {
      type: 'keydown',
      key: 'AltGraph',
      code: 'AltRight',
      metaKey: false,
      altKey: true,
      ctrlKey: true,
      shiftKey: false
    }
    expect(shouldSuppressTerminalModifierKeyboardEvent(altGraphDown, 0)).toBe(false)
    expect(
      shouldSuppressTerminalModifierKeyboardEvent(altGraphDown, KITTY_DISAMBIGUATE_ESCAPE_CODES)
    ).toBe(true)
    expect(shouldSuppressTerminalModifierKeyboardEvent({ ...altGraphDown, type: 'keyup' }, 0)).toBe(
      true
    )
    expect(
      shouldSuppressTerminalModifierKeyboardEvent({ ...altGraphDown, key: 'Control' }, 0)
    ).toBe(true)
  })
})
