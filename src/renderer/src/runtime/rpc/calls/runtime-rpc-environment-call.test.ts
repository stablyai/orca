// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { callRuntimeEnvironmentWithRevision } from './runtime-rpc-environment-call'

describe('callRuntimeEnvironmentWithRevision cancellable shared-control routing', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('routes signal-bearing bots.items.owner.show and owner.list through call + cancelCall instead of subscribe', async () => {
    const deferred = Promise.withResolvers<unknown>()
    const call = vi.fn<(args: { callId?: string; method: string }) => Promise<unknown>>(
      () => deferred.promise
    )
    const cancelCall = vi.fn().mockResolvedValue(undefined)
    const subscribe = vi.fn()
    Object.defineProperty(window, 'api', {
      value: { runtimeEnvironments: { call, cancelCall, subscribe } },
      configurable: true
    })

    const controller = new AbortController()
    const showPromise = callRuntimeEnvironmentWithRevision({
      environmentId: 'env-1',
      method: 'bots.items.owner.show',
      params: { botId: 'b1', item: 'i1' },
      signal: controller.signal
    })

    expect(subscribe).not.toHaveBeenCalled()
    expect(call).toHaveBeenCalledTimes(1)
    const callArgs = call.mock.calls[0]?.[0]
    expect(typeof callArgs?.callId).toBe('string')
    expect(callArgs?.callId?.length).toBeGreaterThan(0)
    expect(callArgs?.method).toBe('bots.items.owner.show')

    controller.abort()
    await expect(showPromise).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancelCall).toHaveBeenCalledWith({ callId: callArgs?.callId })

    // Late resolution after abort is safely ignored.
    deferred.resolve({ id: 'r1', ok: true, result: { stale: true } })
    await Promise.resolve()

    // Completed bots.items.owner.list never calls cancelCall on a subsequent abort.
    call.mockResolvedValueOnce({ id: 'r2', ok: true, result: { items: [] } })
    const listController = new AbortController()
    const listResult = await callRuntimeEnvironmentWithRevision({
      environmentId: 'env-1',
      method: 'bots.items.owner.list',
      params: { botId: 'b1' },
      signal: listController.signal
    })
    expect(listResult).toEqual({ id: 'r2', ok: true, result: { items: [] } })
    listController.abort()
    expect(cancelCall).toHaveBeenCalledTimes(1)
  })

  it('leaves unrelated signal-bearing methods on subscribe untouched', async () => {
    const call = vi.fn()
    const cancelCall = vi.fn().mockResolvedValue(undefined)
    const unsubscribe = vi.fn()
    const subscribe = vi.fn().mockImplementation(async (_args, callbacks) => {
      callbacks.onResponse({ id: 's1', ok: true, result: { sent: true } })
      return { unsubscribe, sendBinary: () => {} }
    })
    Object.defineProperty(window, 'api', {
      value: {
        runtimeEnvironments: {
          call,
          cancelCall,
          subscribe,
          cancelSubscription: vi.fn().mockResolvedValue(undefined)
        }
      },
      configurable: true
    })

    const controller = new AbortController()
    const result = await callRuntimeEnvironmentWithRevision({
      environmentId: 'env-1',
      method: 'agentSession.send',
      params: { sessionId: 's1' },
      signal: controller.signal
    })

    expect(result).toEqual({ id: 's1', ok: true, result: { sent: true } })
    expect(subscribe).toHaveBeenCalledTimes(1)
    expect(call).not.toHaveBeenCalled()
    expect(cancelCall).not.toHaveBeenCalled()
  })
})
