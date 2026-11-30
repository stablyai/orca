import { describe, expect, it } from 'vitest'
import { waitForPromiseWithSignal } from '../../../../src/shared/concurrency/abort-signal-reason'
import { isHostNotConnectedError } from '../../query/host-query-errors'
import { updateFailureCauseOf } from '../../mobile-web-shell/update-recovery/mobile-web-shell-update-failure'
import { markRpcDeliveryUnknown } from '../rpc/rpc-delivery-ambiguity'
import { isRpcNotSent, markRpcNotSent } from '../rpc/rpc-not-sent'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { RpcResponse } from '../rpc/rpc-wire-types'
import { createStableLogicalRpcClient } from './stable-logical-rpc-client'
import { createUndialableDirectClient } from './undialable-direct-endpoint'
import { isLogicalClientSuspendedError } from './logical-client-suspended-error'

// A physical session whose one request the test settles by hand.
function physicalSession() {
  let rejectRequest: (error: Error) => void = () => {}
  const session: RpcClient = {
    sendRequest: () =>
      new Promise<RpcResponse>((_resolve, reject) => {
        rejectRequest = reject
      }),
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  return { session, reject: (error: Error) => rejectRequest(error) }
}

async function settle(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error
  )
}

describe('logical client not-sent producers', () => {
  it('T-P8: a closed logical client refuses before the physical session', async () => {
    const { session } = physicalSession()
    const logical = createStableLogicalRpcClient(session, 'lan')
    logical.close()
    const error = await settle(logical.sendRequest('status.get'))
    expect(error).toMatchObject({ message: 'Client closed' })
    expect(isRpcNotSent(error)).toBe(true)
  })

  it('T-P9a: a suspended client refuses with a marked suspended error', async () => {
    const { session } = physicalSession()
    const logical = createStableLogicalRpcClient(session, 'lan')
    logical.suspendActiveSession()
    const error = await settle(logical.sendRequest('status.get'))
    expect(isLogicalClientSuspendedError(error)).toBe(true)
    expect(isRpcNotSent(error)).toBe(true)
    expect(updateFailureCauseOf(error)).toEqual({ reason: 'not-sent', hostCode: null })
  })

  it('T-P9b: a physical not-sent failure under suspension carries the mark onward', async () => {
    const physical = physicalSession()
    const logical = createStableLogicalRpcClient(physical.session, 'lan')
    const pending = settle(logical.sendRequest('status.get'))
    logical.suspendActiveSession()
    physical.reject(markRpcNotSent(new Error('Connection closed')))
    const error = await pending
    expect(isLogicalClientSuspendedError(error)).toBe(true)
    expect(isRpcNotSent(error)).toBe(true)
  })

  it('T-P9c: an unproven physical failure under suspension stays unmarked and visible', async () => {
    const physical = physicalSession()
    const logical = createStableLogicalRpcClient(physical.session, 'lan')
    const pending = settle(logical.sendRequest('status.get'))
    logical.suspendActiveSession()
    physical.reject(new Error('Connection closed'))
    const error = await pending
    expect(isLogicalClientSuspendedError(error)).toBe(true)
    expect(isRpcNotSent(error)).toBe(false)
    // Host queries still treat it as not connected; the update classifier keeps it bundle-side.
    expect(isHostNotConnectedError(error)).toBe(true)
    expect(updateFailureCauseOf(error)).toEqual({ reason: 'unrecognised-error', hostCode: null })
  })

  it('T-P-wrap: the mark survives the logical passthrough and the signal wait', async () => {
    const physical = physicalSession()
    const logical = createStableLogicalRpcClient(physical.session, 'lan')
    const pending = settle(
      waitForPromiseWithSignal(logical.sendRequest('status.get'), new AbortController().signal)
    )
    const marked = markRpcNotSent(new Error('Not connected: status.get'))
    physical.reject(marked)
    expect(await pending).toBe(marked)
  })

  it('T-P-neg: delivery-unknown wins under suspension and in the classifier', async () => {
    const physical = physicalSession()
    const logical = createStableLogicalRpcClient(physical.session, 'lan')
    const pending = settle(logical.sendRequest('status.get'))
    logical.suspendActiveSession()
    const both = markRpcNotSent(markRpcDeliveryUnknown(new Error('Connection interrupted')))
    physical.reject(both)
    const error = await pending
    expect(error).toBe(both)
    expect(updateFailureCauseOf(error)).toEqual({ reason: 'connection-lost', hostCode: null })
  })
})

describe('undialable endpoint', () => {
  it('T-P10: every refusal of a client that never dials is not-sent', async () => {
    const client = createUndialableDirectClient()
    const disconnected = await settle(
      client.sendRequest('status.get', undefined, { failWhenDisconnected: true })
    )
    expect(isRpcNotSent(disconnected)).toBe(true)
    const waiting = settle(client.sendRequest('status.get'))
    client.close()
    expect(isRpcNotSent(await waiting)).toBe(true)
    expect(isRpcNotSent(await settle(client.sendRequest('status.get')))).toBe(true)
  })

  it('T-P10: a connect timeout is not-sent; a caller abort stays an abort', async () => {
    const client = createUndialableDirectClient()
    const timedOut = await settle(client.sendRequest('status.get', undefined, { timeoutMs: 0 }))
    expect(isRpcNotSent(timedOut)).toBe(true)
    const controller = new AbortController()
    const aborted = settle(
      client.sendRequest('status.get', undefined, { signal: controller.signal })
    )
    controller.abort()
    expect(isRpcNotSent(await aborted)).toBe(false)
  })
})
