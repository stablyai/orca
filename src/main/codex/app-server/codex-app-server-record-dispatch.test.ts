import { describe, expect, it, vi } from 'vitest'
import { CodexAppServerFrameSizeError } from './codex-app-server-frame-size-error'
import { createCodexAppServerRecordDispatcher } from './codex-app-server-record-dispatch'

describe('createCodexAppServerRecordDispatcher.rejectOversized', () => {
  it('ignores an oversized response to a previous app request during reattach without failing the session', () => {
    const onUnhandledFrame = vi.fn()
    const onProtocolFailure = vi.fn()
    const dispatcher = createCodexAppServerRecordDispatcher({
      handlers: { onUnhandledFrame },
      writeResponse: () => {},
      onProtocolFailure,
      previousAppRequestsThrough: 5
    })

    dispatcher.rejectOversized({
      kind: 'line-too-long',
      maxLineBytes: 1024,
      observedBytes: 2048,
      prefix: '{"id":3,"result":{"large":"'
    })

    expect(onProtocolFailure).not.toHaveBeenCalled()
    expect(onUnhandledFrame).toHaveBeenCalledTimes(1)
  })

  it('still fails the protocol for an oversized response id above previousAppRequestsThrough and highestIssued', () => {
    const onProtocolFailure = vi.fn()
    const dispatcher = createCodexAppServerRecordDispatcher({
      handlers: {},
      writeResponse: () => {},
      onProtocolFailure,
      previousAppRequestsThrough: 5
    })

    dispatcher.rejectOversized({
      kind: 'line-too-long',
      maxLineBytes: 1024,
      observedBytes: 2048,
      prefix: '{"id":6,"result":{"large":"'
    })

    expect(onProtocolFailure).toHaveBeenCalledTimes(1)
  })

  it('invokes waiter.onReply before rejecting when a pending request receives an oversized response', () => {
    const order: string[] = []
    const onProtocolFailure = vi.fn()
    const dispatcher = createCodexAppServerRecordDispatcher({
      handlers: {},
      writeResponse: () => {},
      onProtocolFailure
    })

    let rejectedError: Error | undefined
    dispatcher.addPending(1, {
      method: 'turn/start',
      resolve: () => {},
      reject: (error) => {
        order.push('reject')
        rejectedError = error
      },
      timer: undefined,
      onReply: () => {
        order.push('onReply')
      }
    })

    dispatcher.rejectOversized({
      kind: 'line-too-long',
      maxLineBytes: 1024,
      observedBytes: 2048,
      prefix: '{"id":1,"result":{"large":"'
    })

    expect(order).toEqual(['onReply', 'reject'])
    expect(rejectedError).toBeInstanceOf(CodexAppServerFrameSizeError)
    expect(onProtocolFailure).not.toHaveBeenCalled()
  })
})
