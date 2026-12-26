// @vitest-environment happy-dom
import type { IDisposable } from '@xterm/xterm'
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TerminalKittyKeyboardModeTracker } from '../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import { installTerminalPaneInputHandling } from './terminal-pane-pane-input'

function openTerminalPane() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const terminal = new Terminal()
  terminal.open(container)
  const textarea = terminal.textarea
  if (!textarea) {
    throw new Error('xterm helper textarea was not created')
  }
  const imeCompositionDisposablesRef = { current: new Map<number, IDisposable>() }
  const imeNativeTextForwarderDisposablesRef = { current: new Map<number, IDisposable>() }
  installTerminalPaneInputHandling({
    pane: { id: 1, terminal },
    managerRef: { current: null },
    paneKittyKeyboardModesRef: {
      current: new Map([[1, new TerminalKittyKeyboardModeTracker()]])
    },
    settingsRef: { current: null },
    imeCompositionDisposablesRef,
    imeNativeTextForwarderDisposablesRef
  })
  return {
    container,
    terminal,
    textarea,
    dispose: () => {
      for (const d of imeCompositionDisposablesRef.current.values()) {
        d.dispose()
      }
      for (const d of imeNativeTextForwarderDisposablesRef.current.values()) {
        d.dispose()
      }
      terminal.dispose()
      container.remove()
    }
  }
}

function dispatchKey(
  target: HTMLTextAreaElement,
  type: 'keydown' | 'keyup',
  init: KeyboardEventInit
): void {
  target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }))
}

describe('terminal-pane-pane-input column-select cursor cleanup', () => {
  let pane: ReturnType<typeof openTerminalPane>

  beforeEach(() => {
    vi.stubGlobal('OffscreenCanvas', undefined)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: xterm only calls measureText on this stub.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: () => ({ width: 10 })
    } as unknown as CanvasRenderingContext2D)
    pane = openTerminalPane()
  })

  afterEach(() => {
    pane.dispose()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('removes column-select on a suppressed modifier keyup when Alt is no longer pressed', () => {
    dispatchKey(pane.textarea, 'keydown', { key: 'x', code: 'KeyX', altKey: true })
    expect(pane.terminal.element?.classList.contains('column-select')).toBe(true)

    dispatchKey(pane.textarea, 'keyup', { key: 'Alt', code: 'AltLeft', altKey: false })
    expect(pane.terminal.element?.classList.contains('column-select')).toBe(false)
  })

  it('keeps column-select on a suppressed modifier keyup when Alt is still pressed', () => {
    dispatchKey(pane.textarea, 'keydown', { key: 'x', code: 'KeyX', altKey: true })
    expect(pane.terminal.element?.classList.contains('column-select')).toBe(true)

    dispatchKey(pane.textarea, 'keyup', {
      key: 'Control',
      code: 'ControlLeft',
      ctrlKey: false,
      altKey: true
    })
    expect(pane.terminal.element?.classList.contains('column-select')).toBe(true)
  })

  it('keeps column-select on a suppressed modifier keydown even when altKey is false', () => {
    pane.terminal.element?.classList.add('column-select')

    dispatchKey(pane.textarea, 'keydown', {
      key: 'Control',
      code: 'ControlLeft',
      ctrlKey: true,
      altKey: false
    })
    expect(pane.terminal.element?.classList.contains('column-select')).toBe(true)
  })
})
