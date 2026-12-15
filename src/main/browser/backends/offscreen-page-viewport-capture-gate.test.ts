import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { rendererPublicationThrottle } from '../../window/visibility/renderer-publication-throttle'
import {
  captureOffscreenPage,
  changeOffscreenPageViewport
} from './offscreen-page-viewport-capture-gate'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => {}
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function offscreenPage(frameDrawn: Promise<void>): WebContents & { frameWaits: string[] } {
  const frameWaits: string[] = []
  const page = {
    frameWaits,
    isOffscreen: () => true,
    isDestroyed: () => false,
    debugger: {
      isAttached: () => true,
      sendCommand: (method: string) => {
        frameWaits.push(method)
        if (method === 'Page.getFrameTree') {
          return Promise.resolve({ frameTree: { frame: { id: 'main' } } })
        }
        if (method === 'Page.createIsolatedWorld') {
          return Promise.resolve({ executionContextId: 7 })
        }
        return frameDrawn
      }
    },
    // Electron holds this until the page stops loading; the gate must not wait on it.
    executeJavaScriptInIsolatedWorld: () => new Promise(() => {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate calls only these members.
  return page as unknown as WebContents & { frameWaits: string[] }
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

// A capture overlapping a viewport change aborts main on Linux and Windows offscreen pages.
describe('offscreen page viewport and capture gate', () => {
  it('starts a capture only after a pending viewport change has drawn at its new size', async () => {
    const events: string[] = []
    const resized = deferred()
    const frameDrawn = deferred()
    const page = offscreenPage(frameDrawn.promise)

    const change = changeOffscreenPageViewport(page, async () => {
      events.push('resize sent')
      await resized.promise
      events.push('resize answered')
    })
    await flush()
    const capture = captureOffscreenPage(page, async () => {
      events.push('capture started')
    })
    await flush()
    resized.resolve()
    await flush()
    expect(events).toEqual(['resize sent', 'resize answered'])
    events.push('frame drawn')
    frameDrawn.resolve()
    await Promise.all([change, capture])
    expect(events).toEqual(['resize sent', 'resize answered', 'frame drawn', 'capture started'])
  })

  it('sends a viewport change only after the pending capture settles', async () => {
    const events: string[] = []
    const captured = deferred()
    const page = offscreenPage(Promise.resolve())

    const capture = captureOffscreenPage(page, async () => {
      events.push('capture started')
      await captured.promise
      events.push('capture settled')
    })
    await flush()
    const change = changeOffscreenPageViewport(page, async () => {
      events.push('resize sent')
    })
    await flush()
    expect(events).toEqual(['capture started'])
    captured.resolve()
    await Promise.all([capture, change])
    expect(events).toEqual(['capture started', 'capture settled', 'resize sent'])
  })

  it('lets queued captures run when a viewport change never answers', async () => {
    vi.useFakeTimers()
    try {
      const page = offscreenPage(Promise.resolve())
      void changeOffscreenPageViewport(page, () => new Promise<void>(() => {}))
      let captured = false
      const capture = captureOffscreenPage(page, async () => {
        captured = true
      })
      await vi.advanceTimersByTimeAsync(4_000)
      expect(captured).toBe(false)
      await vi.advanceTimersByTimeAsync(1_000)
      await capture
      expect(captured).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits on a hung capture once, not before every later viewport change', async () => {
    vi.useFakeTimers()
    try {
      const page = offscreenPage(Promise.resolve())
      void captureOffscreenPage(page, () => new Promise<void>(() => {}))
      let sent = 0
      const first = changeOffscreenPageViewport(page, async () => {
        sent += 1
      })
      await vi.advanceTimersByTimeAsync(1_000)
      await first
      expect(sent).toBe(1)
      const second = changeOffscreenPageViewport(page, async () => {
        sent += 1
      })
      await vi.advanceTimersByTimeAsync(0)
      await second
      expect(sent).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits for the new-size frame over CDP, so a page still loading does not stall the change', async () => {
    vi.useFakeTimers()
    try {
      const page = offscreenPage(Promise.resolve())
      let done = false
      const change = changeOffscreenPageViewport(page, async () => {}).then(() => {
        done = true
      })
      await vi.advanceTimersByTimeAsync(0)
      await change
      expect(done).toBe(true)
      expect(page.frameWaits).toEqual([
        'Page.getFrameTree',
        'Page.createIsolatedWorld',
        'Runtime.evaluate'
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('releases the publication throttle lease when a viewport change stalls or the page is destroyed', async () => {
    vi.useFakeTimers()
    try {
      const emitter = new EventEmitter()
      let destroyed = false
      const throttledPage = Object.assign(emitter, {
        isOffscreen: () => true,
        isDestroyed: () => destroyed,
        setBackgroundThrottling: vi.fn(),
        debugger: { isAttached: () => false }
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal offscreen WebContents test double for lease release.
      const webContents = throttledPage as unknown as WebContents

      void changeOffscreenPageViewport(webContents, () => new Promise<void>(() => {}))
      await vi.advanceTimersByTimeAsync(0)
      expect(rendererPublicationThrottle.isLeased(webContents)).toBe(true)

      await vi.advanceTimersByTimeAsync(5_000)
      expect(rendererPublicationThrottle.isLeased(webContents)).toBe(false)

      void changeOffscreenPageViewport(webContents, () => new Promise<void>(() => {}))
      await vi.advanceTimersByTimeAsync(0)
      expect(rendererPublicationThrottle.isLeased(webContents)).toBe(true)

      destroyed = true
      emitter.emit('destroyed')
      expect(rendererPublicationThrottle.isLeased(webContents)).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
