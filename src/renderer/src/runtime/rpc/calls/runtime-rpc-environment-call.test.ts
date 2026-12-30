// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { callRuntimeEnvironmentWithRevision } from './runtime-rpc-environment-call'

const setRuntimeEnvApi = (runtimeEnvironments: Record<string, unknown>) =>
  Object.defineProperty(window, 'api', { value: { runtimeEnvironments }, configurable: true })

describe('callRuntimeEnvironmentWithRevision cancellable shared-control routing', () => {
  afterEach(() => vi.restoreAllMocks())

  it('routes signal-bearing bots.items.owner.show and owner.list through call + cancelCall instead of subscribe', async () => {
    const deferred = Promise.withResolvers<unknown>()
    const call = vi.fn<(args: { callId?: string; method: string }) => Promise<unknown>>(
      () => deferred.promise
    )
    const cancelCall = vi.fn().mockResolvedValue(undefined)
    const subscribe = vi.fn()
    setRuntimeEnvApi({ call, cancelCall, subscribe })

    const controller = new AbortController()
    const showPromise = callRuntimeEnvironmentWithRevision({
      environmentId: 'env-1',
      method: 'bots.items.owner.show',
      params: { botId: 'b1', item: 'i1' },
      signal: controller.signal
    })
    expect(subscribe).not.toHaveBeenCalled()
    expect(call).toHaveBeenCalledTimes(1)
    const callId = call.mock.calls[0]?.[0]?.callId
    expect(callId).toBeTruthy()

    controller.abort()
    await expect(showPromise).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancelCall).toHaveBeenCalledWith({ callId })
    deferred.resolve({ id: 'r1', ok: true, result: { stale: true } })
    await Promise.resolve()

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
    const subscribe = vi.fn().mockImplementation(async (_args, callbacks) => {
      callbacks.onResponse({ id: 's1', ok: true, result: { sent: true } })
      return { unsubscribe: vi.fn(), sendBinary: () => {} }
    })
    setRuntimeEnvApi({
      call,
      cancelCall,
      subscribe,
      cancelSubscription: vi.fn().mockResolvedValue(undefined)
    })

    const result = await callRuntimeEnvironmentWithRevision({
      environmentId: 'env-1',
      method: 'agentSession.send',
      params: { sessionId: 's1' },
      signal: new AbortController().signal
    })
    expect(result).toEqual({ id: 's1', ok: true, result: { sent: true } })
    expect([
      subscribe.mock.calls.length,
      call.mock.calls.length,
      cancelCall.mock.calls.length
    ]).toEqual([1, 0, 0])
  })

  it('keeps bots.items.owner.show on call without subscribe when cancelCall is undefined (web client)', async () => {
    const deferred = Promise.withResolvers<unknown>()
    const call = vi.fn<(args: { callId?: string; method: string }) => Promise<unknown>>(
      () => deferred.promise
    )
    const subscribe = vi.fn()
    setRuntimeEnvApi({ call, cancelCall: undefined, subscribe })

    const controller = new AbortController()
    const promise = callRuntimeEnvironmentWithRevision({
      environmentId: 'env-web',
      method: 'bots.items.owner.show',
      params: { botId: 'b1', item: 'i1' },
      signal: controller.signal
    })
    expect([
      subscribe.mock.calls.length,
      call.mock.calls.length,
      call.mock.calls[0]?.[0]?.callId
    ]).toEqual([0, 1, undefined])
    controller.abort()
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
    deferred.resolve({ id: 'r1', ok: true, result: { stale: true } })
    await Promise.resolve()
  })
})
