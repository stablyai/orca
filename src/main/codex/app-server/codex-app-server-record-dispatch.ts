import type { NdjsonRejectedRecord } from '#shared/json-stream/main-process-ndjson-framer'
import type { CodexAppServerConnectionHandlers } from './codex-app-server-connection-types'
import {
  CodexAppServerFrameSizeError,
  oversizedLineError
} from './codex-app-server-frame-size-error'
import { CodexAppServerRequestError } from './codex-app-server-request-error'
import {
  CodexAppServerTimeoutError,
  CodexAppServerUnsupportedError,
  isCodexMethodNotFoundError
} from './codex-app-server-session'
import {
  classifyJsonRpcPrefix,
  type JsonRpcPrefix
} from '#shared/json-stream/json-rpc-record-prefix'
import { readOversizedResponse } from '#shared/json-stream/json-rpc-oversized-response'
import { isPlainRecord } from '#shared/validation/plain-record'
import { withProviderRequestTimeout } from '../../provider-process/provider-request-timeout'

const OVERSIZED_REQUEST_ERROR_CODE = -32001
const MAX_REMEMBERED_TIMEOUTS = 64

type CodexRequest = {
  method: string
  params?: Record<string, unknown>
  /** Null: the caller bounds the wait. */
  timeoutMs: number | null
  onReply?: CodexPendingRequest['onReply']
}

type CodexPendingRequest = {
  method: string
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout> | undefined
  /** Runs on reply/timeout before promise continuations; replies retain stdout notification order. */
  onReply?: (result?: unknown) => void
}

function codexReplyError(method: string, error: Record<string, unknown>): Error {
  const message = typeof error.message === 'string' ? error.message : undefined
  const detail = message ?? 'unknown error'
  return isCodexMethodNotFoundError(error)
    ? new CodexAppServerUnsupportedError(`codex app-server does not support ${method}: ${detail}`)
    : new CodexAppServerRequestError(
        method,
        typeof error.code === 'number' ? error.code : null,
        `codex app-server ${method} failed: ${detail}`,
        message,
        error.data
      )
}

export function createCodexAppServerRecordDispatcher(input: {
  handlers: CodexAppServerConnectionHandlers
  writeResponse: (payload: Record<string, unknown>) => void
  onProtocolFailure: (error: Error) => void
  /** Replies through this id answer a previous app's requests (a reattach's replay): not ours. */
  previousAppRequestsThrough?: number
}): {
  /** Settles with the reply to `id`, its time limit or a failed write. */
  sendRequest: (
    id: number,
    request: CodexRequest,
    write: (payload: Record<string, unknown>) => void
  ) => Promise<unknown>
  failPending: (error: Error) => void
  dispatch: (message: Record<string, unknown>) => void
  rejectOversized: (rejected: NdjsonRejectedRecord & { kind: 'line-too-long' }) => void
} {
  const pending = new Map<number, CodexPendingRequest>()
  const timedOutMethods = new Map<number, string>()
  let highestIssued = -1
  const answersPreviousApp = (id: number): boolean => id <= (input.previousAppRequestsThrough ?? 0)

  const timeOutPending = (id: number): void => {
    const waiter = pending.get(id)
    if (!waiter) {
      return
    }
    pending.delete(id)
    waiter.onReply?.()
    timedOutMethods.set(id, waiter.method)
    const oldest = timedOutMethods.keys().next()
    if (timedOutMethods.size > MAX_REMEMBERED_TIMEOUTS && !oldest.done) {
      timedOutMethods.delete(oldest.value)
    }
  }

  const failPending = (error: Error): void => {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(error)
    }
    pending.clear()
  }

  const settleWithReply = (waiter: CodexPendingRequest, message: Record<string, unknown>): void => {
    const { error } = message
    if (!isPlainRecord(error)) {
      waiter.onReply?.(message.result)
      waiter.resolve(message.result)
      return
    }
    waiter.onReply?.(undefined)
    // The daemon relay dropped this reply for size: the same failure as an unrelayed one.
    const oversized = readOversizedResponse(error)
    if (oversized) {
      input.handlers.onUnhandledFrame?.('frame:oversized-response', {
        reason: 'record-too-large',
        ...oversized,
        id: message.id,
        method: waiter.method
      })
      waiter.reject(
        new CodexAppServerFrameSizeError(waiter.method, oversized.observedBytes, oversized.maxBytes)
      )
      return
    }
    waiter.reject(codexReplyError(waiter.method, error))
  }

  /** Late/unmatched replies belong in diagnostics; no waiting call can interpret them. */
  const warnOfUnawaitedReply = (id: number, error: unknown): void => {
    const timedOutMethod = timedOutMethods.get(id)
    timedOutMethods.delete(id)
    const detail = isPlainRecord(error) ? error.message : undefined
    console.warn(
      timedOutMethod
        ? `[codex-app-server] late reply to ${timedOutMethod} after timeout (id ${id})`
        : `[codex-app-server] reply with no waiting request (id ${id})`,
      ...(typeof detail === 'string' ? [detail] : [])
    )
  }

  const dispatch = (message: Record<string, unknown>): void => {
    const hasMethod = typeof message.method === 'string'
    const hasId = typeof message.id === 'number' || typeof message.id === 'string'
    if (hasMethod && hasId) {
      input.handlers.onServerRequest?.({
        id: message.id as number | string,
        method: message.method as string,
        params: message.params
      })
      return
    }
    if (hasMethod) {
      input.handlers.onNotification?.(message.method as string, message.params)
      return
    }
    if (typeof message.id !== 'number') {
      input.handlers.onUnhandledFrame?.('frame:unclassified', message)
      return
    }
    const waiter = pending.get(message.id)
    if (waiter) {
      pending.delete(message.id)
      clearTimeout(waiter.timer)
      settleWithReply(waiter, message)
    } else if (!answersPreviousApp(message.id)) {
      warnOfUnawaitedReply(message.id, message.error)
    }
  }

  /** False when no request ever had this id, so nothing can take the blame alone. */
  const settleOversizedReply = (
    id: number,
    { observedBytes, maxLineBytes }: NdjsonRejectedRecord & { kind: 'line-too-long' }
  ): boolean => {
    const waiter = pending.get(id)
    if (waiter) {
      pending.delete(id)
      clearTimeout(waiter.timer)
      waiter.onReply?.()
      waiter.reject(new CodexAppServerFrameSizeError(waiter.method, observedBytes, maxLineBytes))
      return true
    }
    if (id <= highestIssued || answersPreviousApp(id)) {
      // Ids only grow, so this answers a timed-out or previous app's request; dropped like any late reply.
      timedOutMethods.delete(id)
      return true
    }
    return false
  }

  const rejectOversized = (rejected: NdjsonRejectedRecord & { kind: 'line-too-long' }): void => {
    // Whole records were lost with it, so no single request can absorb the failure.
    const classification: JsonRpcPrefix = rejected.droppedCompleteRecords
      ? { kind: 'unknown' }
      : classifyJsonRpcPrefix(rejected.prefix)
    const payload = {
      reason: 'record-too-large',
      observedBytes: rejected.observedBytes,
      maxBytes: rejected.maxLineBytes,
      classification: classification.kind,
      ...('id' in classification ? { id: classification.id } : {}),
      ...('method' in classification ? { method: classification.method } : {})
    }
    if (classification.kind === 'response') {
      const expected = settleOversizedReply(classification.id, rejected)
      input.handlers.onUnhandledFrame?.('frame:oversized-response', payload)
      if (!expected) {
        input.onProtocolFailure(oversizedLineError(rejected))
      }
      return
    }
    if (classification.kind === 'server-request') {
      input.writeResponse({
        id: classification.id,
        error: {
          code: OVERSIZED_REQUEST_ERROR_CODE,
          message: `request exceeds ${rejected.maxLineBytes} byte limit`
        }
      })
      input.handlers.onUnhandledFrame?.('frame:oversized-request', payload)
      return
    }
    // Dropping a notification could lose a finished item or a turn's end, so the session ends.
    const notification = classification.kind === 'notification'
    input.handlers.onUnhandledFrame?.(
      notification ? 'frame:oversized-notification' : 'frame:oversized-unclassified',
      payload
    )
    const oversized = new CodexAppServerFrameSizeError(
      'method' in classification ? classification.method : null,
      rejected.observedBytes,
      rejected.maxLineBytes,
      notification ? 'notification' : 'message'
    )
    input.onProtocolFailure(oversized)
  }

  return {
    sendRequest: (id, { method, params, timeoutMs, onReply }, write) =>
      new Promise((resolve, reject) => {
        const timer =
          timeoutMs === null
            ? undefined
            : setTimeout(() => {
                timeOutPending(id)
                reject(
                  withProviderRequestTimeout(
                    new CodexAppServerTimeoutError(
                      `codex app-server ${method} exceeded ${timeoutMs}ms`
                    ),
                    { method, timeoutMs }
                  )
                )
              }, timeoutMs)
        highestIssued = Math.max(highestIssued, id)
        pending.set(id, { method, resolve, reject, timer, onReply })
        try {
          write(params === undefined ? { method, id } : { method, id, params })
        } catch (error) {
          pending.delete(id)
          clearTimeout(timer)
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      }),
    failPending,
    dispatch,
    rejectOversized
  }
}
