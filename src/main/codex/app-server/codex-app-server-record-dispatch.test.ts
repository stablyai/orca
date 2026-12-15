import { describe, expect, it, vi } from 'vitest'
import type { NdjsonRejectedRecord } from '../../../shared/json-stream/main-process-ndjson-framer'
import { CodexAppServerFrameSizeError } from './codex-app-server-frame-size-error'
import { createCodexAppServerRecordDispatcher } from './codex-app-server-record-dispatch'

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
})
