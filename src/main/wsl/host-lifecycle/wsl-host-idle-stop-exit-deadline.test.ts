// #69749: a wake waits only what is left of the old orcad's shutdown window, measured from the
// first idle-stop close, not a fresh window per wake.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  noteWslHostIdleStop,
  waitForIdleStoppedOrcadExit,
  withWslHostIdleStop
} from './wsl-host-idle-stop'

const DISTRO = 'Ubuntu'
const ENVIRONMENT_ID = 'wsl:ubuntu'

/** Resolves the wait and reports whether it ended by now. */
function track(wait: Promise<void>): { done: () => boolean } {
  let done = false
  void wait.then(() => {
    done = true
  })
  return { done: () => done }
}

describe('waiting out an idle-stopped orcad before a wake', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  })
  afterEach(() => {
    // A woken server's ready report ends the hold, so the next test starts clean.
    withWslHostIdleStop(DISTRO, null, { state: 'ready', census: null })
    vi.useRealTimers()
  })

  it('waits only the remainder of the window that began at the close', async () => {
    noteWslHostIdleStop(ENVIRONMENT_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    const wait = track(waitForIdleStoppedOrcadExit(ENVIRONMENT_ID))
    await vi.advanceTimersByTimeAsync(5_900)
    expect(wait.done()).toBe(false)
    await vi.advanceTimersByTimeAsync(100)
    expect(wait.done()).toBe(true)
  })

  it('keeps the first close deadline when the same stop closes again', async () => {
    noteWslHostIdleStop(ENVIRONMENT_ID)
    await vi.advanceTimersByTimeAsync(12_000)
    noteWslHostIdleStop(ENVIRONMENT_ID)
    const wait = track(waitForIdleStoppedOrcadExit(ENVIRONMENT_ID))
    await vi.advanceTimersByTimeAsync(4_000)
    expect(wait.done()).toBe(true)
  })

  it('does not wait at all once the window has passed', async () => {
    noteWslHostIdleStop(ENVIRONMENT_ID)
    await vi.advanceTimersByTimeAsync(20_000)
    const wait = track(waitForIdleStoppedOrcadExit(ENVIRONMENT_ID))
    await vi.advanceTimersByTimeAsync(0)
    expect(wait.done()).toBe(true)
  })

  it('still ends early when liveness sees the old orcad exit', async () => {
    noteWslHostIdleStop(ENVIRONMENT_ID)
    const wait = track(waitForIdleStoppedOrcadExit(ENVIRONMENT_ID))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(wait.done()).toBe(false)
    withWslHostIdleStop(DISTRO, null, { state: 'idle', terminals: 'unverifiable' })
    await vi.advanceTimersByTimeAsync(0)
    expect(wait.done()).toBe(true)
  })
})
