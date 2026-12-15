import { describe, expect, it, vi } from 'vitest'
import type { NdjsonRejectedRecord } from '../../../shared/json-stream/main-process-ndjson-framer'
import { CodexAppServerFrameSizeError } from './codex-app-server-frame-size-error'
import { createCodexAppServerRecordDispatcher } from './codex-app-server-record-dispatch'
import { formatOversizedJsonRpcResponse } from '../../../shared/json-stream/json-rpc-oversized-response'

const oversized = (prefix: string): NdjsonRejectedRecord & { kind: 'line-too-long' } => ({
  kind: 'line-too-long',
  prefix,
  observedBytes: 2048,
  maxLineBytes: 1024
})

describe('createCodexAppServerRecordDispatcher oversized replies', () => {
  it('drops a reattach replay of a previous app reply before this app issued a request', () => {
    const onProtocolFailure = vi.fn()
    const dispatcher = createCodexAppServerRecordDispatcher({
      handlers: {},
      writeResponse: vi.fn(),
      onProtocolFailure,
      previousAppRequestsThrough: 5
    })

    dispatcher.rejectOversized(oversized('{"id":3,"result":{"thread":'))
    expect(onProtocolFailure).not.toHaveBeenCalled()

    dispatcher.rejectOversized(oversized('{"id":6,"result":{"thread":'))
    expect(onProtocolFailure).toHaveBeenCalledWith(expect.any(CodexAppServerFrameSizeError))
  })

  it('runs the waiter onReply before rejecting it, as a normal reply does', () => {
    const order: string[] = []
    const dispatcher = createCodexAppServerRecordDispatcher({
      handlers: {},
      writeResponse: vi.fn(),
      onProtocolFailure: vi.fn()
    })
    dispatcher.addPending(1, {
      method: 'turn/start',
      resolve: vi.fn(),
      reject: (error) => order.push(`reject:${error.name}`),
      timer: undefined,
      onReply: () => order.push('onReply')
    })

    dispatcher.rejectOversized(oversized('{"id":1,"result":{"turn":'))

    expect(order).toEqual(['onReply', 'reject:CodexAppServerFrameSizeError'])
  })

  it('turns a synthetic relay oversized-response error into CodexAppServerFrameSizeError without failing the transport', () => {
    const onProtocolFailure = vi.fn()
    const onUnhandledFrame = vi.fn()
    const order: string[] = []
    let rejectedError: Error | undefined
    const resolved = vi.fn()
    const dispatcher = createCodexAppServerRecordDispatcher({
      handlers: { onUnhandledFrame },
      writeResponse: vi.fn(),
      onProtocolFailure
    })
    dispatcher.addPending(7, {
      method: 'thread/turns/list',
      resolve: vi.fn(),
      reject: (error) => {
        rejectedError = error
        order.push(`reject:${error.name}`)
      },
      timer: undefined,
      onReply: () => order.push('onReply')
    })
    dispatcher.addPending(8, {
      method: 'turn/start',
      resolve: resolved,
      reject: vi.fn(),
      timer: undefined
    })

    const synthetic = JSON.parse(
      formatOversizedJsonRpcResponse(7, 300 * 1024 * 1024, 256 * 1024 * 1024)
    ) as Record<string, unknown>
    dispatcher.dispatch(synthetic)
    dispatcher.dispatch({ id: 8, result: { turn: { id: 'turn-next' } } })

    expect(order).toEqual(['onReply', 'reject:CodexAppServerFrameSizeError'])
    expect(rejectedError).toBeInstanceOf(CodexAppServerFrameSizeError)
    expect((rejectedError as CodexAppServerFrameSizeError).method).toBe('thread/turns/list')
    expect((rejectedError as CodexAppServerFrameSizeError).observedBytes).toBe(300 * 1024 * 1024)
    expect((rejectedError as CodexAppServerFrameSizeError).maxBytes).toBe(256 * 1024 * 1024)
    expect(onUnhandledFrame).toHaveBeenCalledWith(
      'frame:oversized-response',
      expect.objectContaining({
        reason: 'record-too-large',
        id: 7,
        observedBytes: 300 * 1024 * 1024,
        maxBytes: 256 * 1024 * 1024
      })
    )
    expect(onProtocolFailure).not.toHaveBeenCalled()
    expect(resolved).toHaveBeenCalledWith({ turn: { id: 'turn-next' } })
  })
})
