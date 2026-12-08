// @vitest-environment happy-dom
// #53572: bridge-repo pollers also pause while the window is visible but unfocused.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installWindowVisibilityTimeoutPoller } from './window-visibility-timeout-poller'

let focused = true

beforeEach(() => {
  vi.useFakeTimers()
  focused = true
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function install(pauseWhileBlurred?: () => boolean) {
  const run = vi.fn(async () => {})
  const stop = installWindowVisibilityTimeoutPoller({
    run,
    getDelayMs: () => 60_000,
    ...(pauseWhileBlurred ? { pauseWhileBlurred } : {})
  })
  return { run, stop }
}

describe('installWindowVisibilityTimeoutPoller pauseWhileBlurred', () => {
  it('runs no timed poll while blurred and resumes once on regained focus', async () => {
    const { run, stop } = install(() => true)
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(1)
    focused = false
    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(run).toHaveBeenCalledTimes(1)

    focused = true
    // A return from an embedded webview may fire only focusin.
    document.dispatchEvent(new Event('focusin'))
    document.dispatchEvent(new Event('focusin'))
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(2)
    stop()
  })

  it('keeps polling while blurred when the caller is not a bridge repo', async () => {
    const { run, stop } = install(() => false)
    focused = false
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(run).toHaveBeenCalledTimes(6)
    stop()
  })

  it('keeps polling while blurred for callers without the option', async () => {
    const { run, stop } = install()
    focused = false
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(run).toHaveBeenCalledTimes(6)
    stop()
  })
})
