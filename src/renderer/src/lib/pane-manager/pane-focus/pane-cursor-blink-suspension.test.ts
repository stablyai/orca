// @vitest-environment happy-dom
import type { Terminal } from '@xterm/xterm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  attachDomCursorBlinkIdleSuspension,
  DOM_CURSOR_BLINK_IDLE_MS,
  isTerminalCursorBlinkSuspended,
  resumeTerminalCursorBlink,
  setTerminalCursorBlinkOption,
  suspendTerminalCursorBlink,
  syncDomCursorBlinkIdleForRenderer
} from './pane-cursor-blink-suspension'

type TestTerminal = {
  terminal: Terminal
  element: HTMLDivElement
  decPrivateModes: { cursorBlink?: boolean }
  fireUserInput: () => void
  fireDataOnly: () => void
  refreshedRows: [number, number][]
}

function createTestTerminal(cursorBlink = true): TestTerminal {
  const element = document.createElement('div')
  document.body.appendChild(element)
  const userInputListeners = new Set<() => void>()
  const dataListeners = new Set<(data: string) => void>()
  const decPrivateModes: { cursorBlink?: boolean } = {}
  const refreshedRows: [number, number][] = []
  const options = { cursorBlink }
  const terminalStub = {
    element,
    options,
    buffer: { active: { cursorY: 3 } },
    refresh: (start: number, end: number) => {
      refreshedRows.push([start, end])
    },
    onData: (listener: (data: string) => void) => {
      dataListeners.add(listener)
      return { dispose: () => dataListeners.delete(listener) }
    },
    _core: {
      coreService: {
        decPrivateModes,
        onUserInput: (listener: () => void) => {
          userInputListeners.add(listener)
          return { dispose: () => userInputListeners.delete(listener) }
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub provides only the Terminal members exercised by cursor blink suspension.
  const terminal = terminalStub as unknown as Terminal

  return {
    terminal,
    element,
    decPrivateModes,
    fireUserInput: () => {
      for (const listener of userInputListeners) {
        listener()
      }
    },
    fireDataOnly: () => {
      for (const listener of dataListeners) {
        listener('\x1b[1;1H')
      }
    },
    refreshedRows
  }
}

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('pane-cursor-blink-suspension', () => {
  it('composes hidden and idle reasons and preserves settings and DEC overrides', () => {
    const { terminal, decPrivateModes, refreshedRows } = createTestTerminal(false)
    decPrivateModes.cursorBlink = true

    suspendTerminalCursorBlink(terminal, 'idle')
    expect(isTerminalCursorBlinkSuspended(terminal)).toBe(true)
    expect(isTerminalCursorBlinkSuspended(terminal, 'idle')).toBe(true)
    expect(isTerminalCursorBlinkSuspended(terminal, 'hidden')).toBe(false)
    expect(terminal.options.cursorBlink).toBe(false)
    expect(decPrivateModes.cursorBlink).toBe(false)
    expect(refreshedRows).toEqual([[3, 3]])

    suspendTerminalCursorBlink(terminal, 'hidden')
    setTerminalCursorBlinkOption(terminal, true)
    expect(terminal.options.cursorBlink).toBe(false)

    resumeTerminalCursorBlink(terminal, 'idle')
    expect(isTerminalCursorBlinkSuspended(terminal, 'idle')).toBe(false)
    expect(isTerminalCursorBlinkSuspended(terminal, 'hidden')).toBe(true)
    expect(terminal.options.cursorBlink).toBe(false)

    resumeTerminalCursorBlink(terminal, 'hidden')
    expect(isTerminalCursorBlinkSuspended(terminal)).toBe(false)
    expect(terminal.options.cursorBlink).toBe(true)
    expect(decPrivateModes.cursorBlink).toBe(true)
  })

  it('parks DOM cursor blink after 10 s without typing and resumes on real typing, never on output', async () => {
    vi.useFakeTimers()
    const { terminal, element, fireUserInput, fireDataOnly } = createTestTerminal(true)
    element.classList.add('focus')
    const pane: { terminal: Terminal; webglAddon: object | null } = { terminal, webglAddon: null }

    const cleanup = attachDomCursorBlinkIdleSuspension(pane)

    vi.advanceTimersByTime(DOM_CURSOR_BLINK_IDLE_MS - 1)
    expect(terminal.options.cursorBlink).toBe(true)

    vi.advanceTimersByTime(1)
    expect(terminal.options.cursorBlink).toBe(false)
    expect(isTerminalCursorBlinkSuspended(terminal, 'idle')).toBe(true)

    // Output / synthetic data must never re-arm blink.
    fireDataOnly()
    await Promise.resolve()
    expect(terminal.options.cursorBlink).toBe(false)
    expect(isTerminalCursorBlinkSuspended(terminal, 'idle')).toBe(true)

    // Real typing resumes blink on the next microtask and resets the 10 s timer.
    fireUserInput()
    await Promise.resolve()
    expect(terminal.options.cursorBlink).toBe(true)
    expect(isTerminalCursorBlinkSuspended(terminal, 'idle')).toBe(false)

    vi.advanceTimersByTime(DOM_CURSOR_BLINK_IDLE_MS)
    expect(terminal.options.cursorBlink).toBe(false)

    // Attaching WebGL releases idle suspension and keeps WebGL unparked.
    pane.webglAddon = {}
    syncDomCursorBlinkIdleForRenderer(terminal)
    expect(terminal.options.cursorBlink).toBe(true)
    expect(isTerminalCursorBlinkSuspended(terminal, 'idle')).toBe(false)

    vi.advanceTimersByTime(DOM_CURSOR_BLINK_IDLE_MS * 2)
    expect(terminal.options.cursorBlink).toBe(true)

    cleanup()
  })

  it('does not park blink if the terminal element disconnects without a focusout event', () => {
    vi.useFakeTimers()
    const { terminal, element } = createTestTerminal(true)
    element.classList.add('focus')
    const pane = { terminal, webglAddon: null }

    const cleanup = attachDomCursorBlinkIdleSuspension(pane)
    // Missed focusout: element removed from DOM while focused.
    element.remove()

    vi.advanceTimersByTime(DOM_CURSOR_BLINK_IDLE_MS)
    expect(terminal.options.cursorBlink).toBe(true)
    expect(isTerminalCursorBlinkSuspended(terminal, 'idle')).toBe(false)

    cleanup()
  })
})
