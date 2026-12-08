// @vitest-environment happy-dom
// #53572: bridge-repo pollers also pause while the window is visible but unfocused.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { installWindowVisibilityTimeoutPoller } from './window-visibility-timeout-poller'

// Main's whole-window active report, relayed to the renderer.
let reportActive: (active: boolean) => void = () => {}

beforeAll(() => {
  vi.stubGlobal('api', {
    ui: {
      onWindowActiveChanged: (callback: (active: boolean) => void) => {
        reportActive = callback
        return () => {}
      },
      isWindowActive: () => new Promise<boolean>(() => {})
    }
  })
})

beforeEach(() => {
  vi.useFakeTimers()
  reportActive(true)
})

afterEach(() => {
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
    reportActive(false)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(run).toHaveBeenCalledTimes(1)

    // Main's report alone resumes it (moving out of a webview may fire no DOM focus), and a
    // window focus event right after it does not add a second run.
    reportActive(true)
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(2)
    stop()
  })

  it('keeps polling while blurred when the caller is not a bridge repo', async () => {
    const { run, stop } = install(() => false)
    reportActive(false)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(run).toHaveBeenCalledTimes(6)
    stop()
  })

  it('keeps polling while blurred for callers without the option', async () => {
    const { run, stop } = install()
    reportActive(false)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(run).toHaveBeenCalledTimes(6)
    stop()
  })
})
