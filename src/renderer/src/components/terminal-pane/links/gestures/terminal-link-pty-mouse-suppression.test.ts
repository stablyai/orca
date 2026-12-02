// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import { installTerminalLinkPtyMouseSuppression } from './terminal-link-pty-mouse-suppression'

const PRESS = '\x1b[<0;5;3M'
const RELEASE = '\x1b[<0;5;3m'
const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  vi.restoreAllMocks()
})

/** A mouse-aware TUI pane whose xterm emits one SGR report per press and release. */
function mouseAwarePane(winner?: (claim: () => boolean) => void) {
  const element = document.createElement('div')
  document.body.append(element)
  const terminal = { element, options: {} } as unknown as Terminal
  const suppression = installTerminalLinkPtyMouseSuppression(
    terminal,
    () => false,
    () => false,
    () => true,
    () => true
  )
  const forwarded: string[] = []
  const emit = (data: string) => suppression.handlePtyInput(data, (d) => forwarded.push(d))
  let opened = 0
  element.addEventListener('mousedown', () => emit(PRESS))
  element.addEventListener('mouseup', (event) => {
    emit(RELEASE)
    if (winner) {
      winner(suppression.claimAction)
      opened += 1
      event.stopPropagation()
    }
  })
  cleanups.push(() => {
    suppression.dispose()
    element.remove()
  })
  // The deferral's fallback is a 0 ms window timer; run it by hand instead of waiting on the clock.
  const timers: (() => void)[] = []
  vi.spyOn(window, 'setTimeout').mockImplementation((handler) => {
    if (typeof handler === 'function') {
      timers.push(() => handler())
    }
    return timers.length
  })
  const click = () => {
    const init = { bubbles: true, button: 0, metaKey: true, ctrlKey: true }
    element.dispatchEvent(new MouseEvent('mousedown', init))
    element.dispatchEvent(new MouseEvent('mouseup', init))
    for (const run of timers.splice(0)) {
      run()
    }
  }
  return { click, forwarded, opened: () => opened }
}

describe('deferred PTY mouse input on a Cmd/Ctrl link click (F13)', () => {
  it('drops the held reports when the file open claims the gesture', () => {
    const pane = mouseAwarePane((claim) => expect(claim()).toBe(true))
    pane.click()
    expect(pane.opened()).toBe(1)
    expect(pane.forwarded).toEqual([])
  })

  it('replays the held reports in order when nothing claims the gesture', () => {
    const pane = mouseAwarePane()
    pane.click()
    expect(pane.forwarded).toEqual([PRESS, RELEASE])
  })
})
