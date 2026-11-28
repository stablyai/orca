import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rendererPublicationThrottle } from '../../window/visibility/renderer-publication-throttle'
import { followPublicationLeasesWithFrameRate } from './offscreen-page-frame-rate'

/** Records every rate the compositor is told, as Electron's view does on each setFrameRate call. */
class FakeOffscreenContents extends EventEmitter {
  viewRate = 60
  readonly rateCalls: number[] = []
  setFrameRate(rate: number): void {
    this.viewRate = rate
    this.rateCalls.push(rate)
  }
  getFrameRate(): number {
    return this.viewRate
  }
  isDestroyed(): boolean {
    return false
  }
  isFocused(): boolean {
    return false
  }
  setBackgroundThrottling(): void {}
  capturePage(): Promise<unknown> {
    return Promise.resolve()
  }
}

describe('followPublicationLeasesWithFrameRate', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  // Every setFrameRate restarts the compositor clock; one landing during a resize and a capture
  // crashes the offscreen compositor on Linux and Windows, so only real rate changes may call it.
  it('tells the compositor only when the rate actually changes', () => {
    const contents = new FakeOffscreenContents()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements every WebContents member the frame-rate follower and the throttle call.
    followPublicationLeasesWithFrameRate(contents as unknown as WebContents)
    expect(contents.rateCalls).toEqual([5])

    const releaseStream = rendererPublicationThrottle.acquire(contents)
    expect(contents.rateCalls).toEqual([5, 60])
    // Captures and commands during the stream, and the page's own navigation, keep the rate.
    for (let i = 0; i < 5; i++) {
      rendererPublicationThrottle.acquire(contents)()
      contents.emit('did-navigate')
    }
    releaseStream()
    vi.advanceTimersByTime(1_000)
    rendererPublicationThrottle.acquire(contents)()
    expect(contents.rateCalls).toEqual([5, 60])

    // A cross-site view that committed with a stale rate gets the current one.
    contents.viewRate = 5
    contents.emit('did-navigate')
    expect(contents.rateCalls).toEqual([5, 60, 60])

    vi.advanceTimersByTime(20_000)
    expect(contents.rateCalls).toEqual([5, 60, 60, 5])
  })
})
