import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BROWSER_EXTENSION_API_ACTIVE_TABS_URL,
  encodeBrowserExtensionWireJson
} from '../../../../shared/browser/extensions/browser-extension-worker-api'
import { createWorkerActiveTabsController } from './browser-extension-worker-active-tabs'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(encodeBrowserExtensionWireJson(body), { status })
}

describe('createWorkerActiveTabsController', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('defers subscription until requested and uses line 1 on cold-start subscribe', async () => {
    const post = vi.fn<(_url: string, _body: unknown) => Promise<Response>>()
    const ctrl = createWorkerActiveTabsController(Promise.resolve('tok'), post)
    const seen: (number[] | null)[] = []
    ctrl.sync.onChange((ids) => void seen.push(ids))

    expect(ctrl.isRequested()).toBe(false)
    expect(ctrl.sync.subscribe()).toBeNull()
    expect(ctrl.isRequested()).toBe(true)

    // Cold-start open with subscribedOnOpen=true skips /api/active-tabs and settles on line 1 push.
    ctrl.onStreamOpened(true)
    expect(post).not.toHaveBeenCalled()

    let readyResolved = false
    const ready = ctrl.sync.whenReady!().then(() => {
      readyResolved = true
    })
    await Promise.resolve()
    expect(readyResolved).toBe(false)

    ctrl.onSnapshotPush([10, 20])
    await ready
    expect(readyResolved).toBe(true)
    expect(seen).toEqual([[10, 20]])
  })

  it('subscribes late when stream is already open or in flight, letting newer pushes win', async () => {
    let resolveHttp: (res: Response) => void = () => {}
    const post = vi.fn<(_url: string, _body: unknown) => Promise<Response>>(
      () =>
        new Promise<Response>((resolve) => {
          resolveHttp = resolve
        })
    )
    const ctrl = createWorkerActiveTabsController(Promise.resolve('tok'), post)
    const seen: (number[] | null)[] = []
    ctrl.sync.onChange((ids) => void seen.push(ids))

    // Late subscribe while /api/events was in flight (subscribedOnOpen=false).
    ctrl.sync.subscribe()
    expect(post).not.toHaveBeenCalled()
    ctrl.onStreamOpened(false)
    await Promise.resolve()
    expect(post).toHaveBeenCalledWith(BROWSER_EXTENSION_API_ACTIVE_TABS_URL, { token: 'tok' })

    // A newer stream push arrives before the slower HTTP reply: push wins and HTTP reply is ignored.
    ctrl.onSnapshotPush([99])
    resolveHttp(jsonResponse([11]))
    await Promise.resolve()
    await Promise.resolve()
    expect(seen).toEqual([[99]])
  })

  it('retries transient /api/active-tabs failures on an open stream, stops on 403, and discards stale generations', async () => {
    const post = vi
      .fn<(_url: string, _body: unknown) => Promise<Response>>()
      .mockRejectedValueOnce(new Error('transient'))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(jsonResponse(null, 200))
      .mockResolvedValueOnce(jsonResponse([42], 200))

    const ctrl = createWorkerActiveTabsController(Promise.resolve('tok'), post)
    const seen: (number[] | null)[] = []
    ctrl.sync.onChange((ids) => void seen.push(ids))

    ctrl.onStreamOpened(false)
    ctrl.sync.subscribe()
    await vi.advanceTimersByTimeAsync(0)
    expect(post).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([])

    // First retry hits 500, schedules another retry.
    await vi.advanceTimersByTimeAsync(1000)
    expect(post).toHaveBeenCalledTimes(2)
    expect(seen).toEqual([])

    // Second retry returns null (transient !context.stream), schedules another retry.
    await vi.advanceTimersByTimeAsync(1000)
    expect(post).toHaveBeenCalledTimes(3)
    expect(seen).toEqual([])

    // Third retry succeeds and populates snapshot.
    await vi.advanceTimersByTimeAsync(1000)
    expect(post).toHaveBeenCalledTimes(4)
    expect(seen).toEqual([[42]])

    // Stream drop fails closed with null.
    ctrl.onStreamDropped()
    expect(seen).toEqual([[42], null])

    // 403 refusal on a subsequent stream does not retry.
    post.mockReset()
    post.mockResolvedValue(new Response(null, { status: 403 }))
    ctrl.onStreamOpened(false)
    await vi.advanceTimersByTimeAsync(5000)
    expect(post).toHaveBeenCalledTimes(1)

    // Stale HTTP response from a dropped generation must not apply after drop.
    let resolveStale: (res: Response) => void = () => {}
    post.mockReset()
    post.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveStale = resolve
        })
    )
    ctrl.onStreamOpened(false)
    await Promise.resolve()
    ctrl.onStreamDropped()
    resolveStale(jsonResponse([77]))
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual([[42], null, null])

    // Stopping events while a fresh controller is waiting settles whenReady immediately.
    const stoppedCtrl = createWorkerActiveTabsController(Promise.resolve(null), post)
    stoppedCtrl.sync.subscribe()
    let stoppedReady = false
    const pending = stoppedCtrl.sync.whenReady!().then(() => {
      stoppedReady = true
    })
    await Promise.resolve()
    expect(stoppedReady).toBe(false)
    stoppedCtrl.onEventsStopped()
    await pending
    expect(stoppedReady).toBe(true)
  })
})
