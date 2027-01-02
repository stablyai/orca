// @vitest-environment happy-dom
import type { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installTerminalPaneInputHandling } from '@/components/terminal-pane/input/terminal-pane-pane-input'
import { TerminalKittyKeyboardModeTracker } from '../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import {
  installWindowsCtrlAltChordRepair,
  isGenuineWindowsCtrlAltChord
} from './terminal-windows-ctrl-alt-chord-classification'

const WINDOWS_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36'

function chordEvent(overrides: Record<string, unknown> = {}) {
  return {
    type: 'keydown',
    ctrlKey: true,
    altKey: true,
    metaKey: false,
    shiftKey: false,
    getModifierState: () => false,
    ...overrides
  }
}

function dispatchTerminalKey(
  target: HTMLTextAreaElement,
  type: 'keydown' | 'keypress' | 'keyup',
  init: KeyboardEventInit & { keyCode?: number; charCode?: number; altGraph?: boolean }
): KeyboardEvent {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })
  if (init.keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { value: init.keyCode })
  }
  if (init.charCode !== undefined) {
    Object.defineProperty(event, 'charCode', { value: init.charCode })
  }
  Object.defineProperty(event, 'getModifierState', {
    value: (keyArg: string) =>
      (keyArg === 'AltGraph' && init.altGraph === true) ||
      (keyArg === 'Control' && init.ctrlKey === true) ||
      (keyArg === 'Alt' && init.altKey === true) ||
      (keyArg === 'Shift' && init.shiftKey === true) ||
      (keyArg === 'Meta' && init.metaKey === true)
  })
  target.dispatchEvent(event)
  return event
}

async function openWindowsTerminal(pushKittyFlags?: string) {
  const { Terminal: XtermTerminal } = await import('@xterm/xterm')
  const container = document.createElement('div')
  document.body.appendChild(container)
  const terminal: Terminal = new XtermTerminal(
    pushKittyFlags ? { vtExtensions: { kittyKeyboard: true } } : undefined
  )
  terminal.open(container)
  const textarea = terminal.textarea
  if (!textarea) {
    throw new Error('xterm helper textarea was not created')
  }
  const sent: string[] = []
  terminal.onData((data) => sent.push(data))
  return { container, terminal, textarea, sent }
}

describe('isGenuineWindowsCtrlAltChord (#38597)', () => {
  it('treats Windows Left Ctrl+Left Alt AltGr-emulated composing keys as third-level text', () => {
    const composing = [
      // pt-BR ABNT2
      { code: 'KeyW', key: '?' },
      { code: 'KeyQ', key: '/' },
      { code: 'KeyE', key: '°' },
      { code: 'Digit1', key: '¹' },
      { code: 'Equal', key: '§' },
      // German
      { code: 'KeyQ', key: '@' },
      { code: 'KeyE', key: '€' },
      { code: 'Digit7', key: '{' },
      { code: 'Minus', key: '\\' },
      // French AZERTY
      { code: 'Digit2', key: '~' },
      // Polish
      { code: 'KeyA', key: 'ą' },
      { code: 'KeyA', key: 'Ą', shiftKey: true },
      // Dead key and keypress
      { code: 'BracketLeft', key: 'Dead' },
      { type: 'keypress', code: 'KeyW', key: '?' }
    ]
    for (const sample of composing) {
      expect(isGenuineWindowsCtrlAltChord(chordEvent(sample)), JSON.stringify(sample)).toBe(false)
    }
  })

  it('keeps genuine non-composing Windows Ctrl+Alt chords enabled', () => {
    const chords = [
      { code: 'KeyU', key: 'u' },
      { code: 'KeyU', key: 'U', shiftKey: true },
      { code: 'Digit2', key: '2' },
      { code: 'Semicolon', key: ';' },
      { code: 'Backspace', key: 'Backspace' },
      {}
    ]
    for (const sample of chords) {
      expect(isGenuineWindowsCtrlAltChord(chordEvent(sample)), JSON.stringify(sample)).toBe(true)
    }
  })

  it('uses the prefetched layout map for non-Latin base keys and composed punctuation', async () => {
    vi.resetModules()
    const layoutMap = new Map([
      ['KeyW', 'ц'],
      ['BracketLeft', '`']
    ])
    const originalKeyboard = Object.getOwnPropertyDescriptor(window.navigator, 'keyboard')
    Object.defineProperty(window.navigator, 'keyboard', {
      configurable: true,
      value: {
        getLayoutMap: async () => layoutMap,
        addEventListener: () => {},
        removeEventListener: () => {}
      }
    })
    try {
      const layout = await import('@/lib/keyboard-layout/layout-base-character')
      const classifier = await import('./terminal-windows-ctrl-alt-chord-classification')
      layout.prefetchLayoutCharacters()
      await Promise.resolve()
      await Promise.resolve()

      expect(classifier.isGenuineWindowsCtrlAltChord(chordEvent({ code: 'KeyW', key: 'ц' }))).toBe(
        true
      )
      expect(
        classifier.isGenuineWindowsCtrlAltChord(chordEvent({ code: 'BracketLeft', key: '[' }))
      ).toBe(false)
    } finally {
      if (originalKeyboard) {
        Object.defineProperty(window.navigator, 'keyboard', originalKeyboard)
      } else {
        Reflect.deleteProperty(window.navigator, 'keyboard')
      }
    }
  })
})

describe('installWindowsCtrlAltChordRepair with xterm Terminal (#38597)', () => {
  const disposables: (() => void)[] = []

  beforeEach(() => {
    vi.resetModules()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: xterm's DOM renderer only calls measureText on this context.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: () => ({ width: 10 })
    } as unknown as CanvasRenderingContext2D)
    vi.stubGlobal('navigator', {
      ...window.navigator,
      userAgent: WINDOWS_CHROME_UA,
      platform: 'Win32'
    })
  })

  afterEach(() => {
    while (disposables.length > 0) {
      disposables.pop()?.()
    }
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('emits composed ? instead of ESC ^W and suppresses column-select cursor in legacy mode', async () => {
    const { container, terminal, textarea, sent } = await openWindowsTerminal()
    disposables.push(() => {
      terminal.dispose()
      container.remove()
    })
    expect(installWindowsCtrlAltChordRepair(terminal, WINDOWS_CHROME_UA)).toBe(true)

    const down = dispatchTerminalKey(textarea, 'keydown', {
      key: '?',
      code: 'KeyW',
      keyCode: 87,
      ctrlKey: true,
      altKey: true
    })
    expect(down.defaultPrevented).toBe(false)
    expect(terminal.element?.classList.contains('column-select')).toBe(false)

    dispatchTerminalKey(textarea, 'keypress', {
      key: '?',
      code: 'KeyW',
      charCode: 63,
      keyCode: 63,
      ctrlKey: true,
      altKey: true
    })
    expect(sent).toEqual(['?'])
    expect(terminal.element?.classList.contains('column-select')).toBe(false)

    const genuineDown = dispatchTerminalKey(textarea, 'keydown', {
      key: 'u',
      code: 'KeyU',
      keyCode: 85,
      ctrlKey: true,
      altKey: true
    })
    expect(genuineDown.defaultPrevented).toBe(true)
    expect(sent).toEqual(['?', '\x1b\x15'])
    expect(terminal.element?.classList.contains('column-select')).toBe(false)
  })

  it('passes composed ? through Kitty keyboard mode without sending CSI-u', async () => {
    const { container, terminal, textarea, sent } = await openWindowsTerminal('\x1b[>7u')
    disposables.push(() => {
      terminal.dispose()
      container.remove()
    })
    await new Promise<void>((resolve) => terminal.write('\x1b[>7u', resolve))
    expect(installWindowsCtrlAltChordRepair(terminal, WINDOWS_CHROME_UA)).toBe(true)

    const down = dispatchTerminalKey(textarea, 'keydown', {
      key: '?',
      code: 'KeyW',
      keyCode: 87,
      ctrlKey: true,
      altKey: true
    })
    expect(down.defaultPrevented).toBe(false)
    expect(terminal.element?.classList.contains('column-select')).toBe(false)

    dispatchTerminalKey(textarea, 'keypress', {
      key: '?',
      code: 'KeyW',
      charCode: 63,
      keyCode: 63,
      ctrlKey: true,
      altKey: true
    })
    dispatchTerminalKey(textarea, 'keyup', {
      key: '?',
      code: 'KeyW',
      keyCode: 87,
      ctrlKey: true,
      altKey: true
    })
    expect(sent).toEqual(['?'])

    dispatchTerminalKey(textarea, 'keydown', {
      key: 'u',
      code: 'KeyU',
      keyCode: 85,
      ctrlKey: true,
      altKey: true
    })
    dispatchTerminalKey(textarea, 'keyup', {
      key: 'u',
      code: 'KeyU',
      keyCode: 85,
      ctrlKey: true,
      altKey: true
    })
    expect(sent).toHaveLength(3)
    expect(sent[2]).toContain(':3u')
  })

  it('keeps plain Alt column-select working and clears it on Ctrl+Alt or suppressed Alt keyup', async () => {
    const { container, terminal, textarea } = await openWindowsTerminal()
    disposables.push(() => {
      terminal.dispose()
      container.remove()
    })
    expect(installWindowsCtrlAltChordRepair(terminal, WINDOWS_CHROME_UA)).toBe(true)
    installTerminalPaneInputHandling({
      pane: { id: 1, terminal },
      managerRef: { current: null },
      paneKittyKeyboardModesRef: {
        current: new Map([[1, new TerminalKittyKeyboardModeTracker()]])
      },
      settingsRef: { current: null },
      imeCompositionDisposablesRef: { current: new Map() },
      imeNativeTextForwarderDisposablesRef: { current: new Map() }
    })

    // Non-modifier Alt keydown enables column-select.
    dispatchTerminalKey(textarea, 'keydown', {
      key: 'x',
      code: 'KeyX',
      keyCode: 88,
      altKey: true
    })
    expect(terminal.element?.classList.contains('column-select')).toBe(true)

    // Ctrl+Alt clears column-select.
    dispatchTerminalKey(textarea, 'keydown', {
      key: '?',
      code: 'KeyW',
      keyCode: 87,
      ctrlKey: true,
      altKey: true
    })
    expect(terminal.element?.classList.contains('column-select')).toBe(false)

    // Re-enable column-select, then release Alt (suppressed modifier keyup).
    dispatchTerminalKey(textarea, 'keydown', {
      key: 'x',
      code: 'KeyX',
      keyCode: 88,
      altKey: true
    })
    expect(terminal.element?.classList.contains('column-select')).toBe(true)
    dispatchTerminalKey(textarea, 'keyup', {
      key: 'Alt',
      code: 'AltLeft',
      keyCode: 18,
      altKey: false
    })
    expect(terminal.element?.classList.contains('column-select')).toBe(false)
  })
})
