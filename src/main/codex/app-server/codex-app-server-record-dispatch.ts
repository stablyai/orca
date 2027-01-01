import type { NdjsonRejectedRecord } from '#shared/json-stream/main-process-ndjson-framer'
import type { CodexAppServerConnectionHandlers } from './codex-app-server-connection-types'
import {
  CodexAppServerFrameSizeError,
  oversizedLineError
} from './codex-app-server-frame-size-error'
import { codexErrorText } from './codex-error-address'
import { CodexAppServerRequestError } from './codex-app-server-request-error'
import {
  CodexAppServerUnsupportedError,
  isCodexMethodNotFoundError
} from './codex-app-server-session'
import {
  classifyJsonRpcPrefix,
  type JsonRpcPrefix
} from '#shared/json-stream/json-rpc-record-prefix'
import { readOversizedResponse } from '#shared/json-stream/json-rpc-oversized-response'
import { isPlainRecord } from '#shared/validation/plain-record'

const OVERSIZED_REQUEST_ERROR_CODE = -32001
const MAX_REMEMBERED_TIMEOUTS = 64

type CodexPendingRequest = {
  method: string
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout> | undefined
  /** Runs on reply/timeout before promise continuations; replies retain stdout notification order. */
  onReply?: (result?: unknown) => void
}

export function createCodexAppServerRecordDispatcher(input: {
  handlers: CodexAppServerConnectionHandlers
  writeResponse: (payload: Record<string, unknown>) => void
  onProtocolFailure: (error: Error) => void
  /** Replies through this id answer a previous app's requests (a reattach's replay): not ours. */
  previousAppRequestsThrough?: number
}): {
  addPending: (id: number, waiter: CodexPendingRequest) => void
  deletePending: (id: number) => void
  timeOutPending: (id: number) => void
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
    if (!waiter && answersPreviousApp(message.id)) {
      return
    }
    if (!waiter) {
      // Late/unmatched replies belong in diagnostics; no waiting call can interpret them.
      const timedOutMethod = timedOutMethods.get(message.id)
      timedOutMethods.delete(message.id)
      const error = isPlainRecord(message.error) ? message.error.message : undefined
      console.warn(
        timedOutMethod
          ? `[codex-app-server] late reply to ${timedOutMethod} after timeout (id ${message.id})`
          : `[codex-app-server] reply with no waiting request (id ${message.id})`,
        ...(typeof error === 'string' ? [codexErrorText(error)] : [])
      )
      return
    }
    pending.delete(message.id)
    clearTimeout(waiter.timer)
    const error = message.error
    waiter.onReply?.(isPlainRecord(error) ? undefined : message.result)
    if (isPlainRecord(error)) {
      const detail =
        typeof error.message === 'string' ? codexErrorText(error.message) : 'unknown error'
      // The daemon relay dropped this reply for size: the same failure as an unrelayed one.
      const oversized = readOversizedResponse(error)
      if (oversized) {
        input.handlers.onUnhandledFrame?.('frame:oversized-response', {
          reason: 'record-too-large',
          ...oversized,
          id: message.id,
          method: waiter.method
        })
      }
      waiter.reject(
        oversized
          ? new CodexAppServerFrameSizeError(
              waiter.method,
              oversized.observedBytes,
              oversized.maxBytes
            )
          : isCodexMethodNotFoundError(error)
            ? new CodexAppServerUnsupportedError(
                `codex app-server does not support ${waiter.method}: ${detail}`
              )
            : new CodexAppServerRequestError(
                waiter.method,
                typeof error.code === 'number' ? error.code : null,
                `codex app-server ${waiter.method} failed: ${detail}`,
                typeof error.message === 'string' ? error.message : undefined,
                error.data
              )
      )
      return
    }
    waiter.resolve(message.result)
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
      const waiter = pending.get(classification.id)
      if (waiter) {
        pending.delete(classification.id)
        clearTimeout(waiter.timer)
        waiter.onReply?.()
        waiter.reject(
          new CodexAppServerFrameSizeError(
            waiter.method,
            rejected.observedBytes,
            rejected.maxLineBytes
          )
        )
      } else if (classification.id <= highestIssued || answersPreviousApp(classification.id)) {
        // Ids only grow, so this answers a timed-out or previous app's request; dropped like any late reply.
        timedOutMethods.delete(classification.id)
      } else {
        // No request ever had this id, so nothing can take the blame alone.
        input.handlers.onUnhandledFrame?.('frame:oversized-response', payload)
        input.onProtocolFailure(oversizedLineError(rejected))
        return
      }
      input.handlers.onUnhandledFrame?.('frame:oversized-response', payload)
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
    addPending: (id, waiter) => {
      highestIssued = Math.max(highestIssued, id)
      pending.set(id, waiter)
    },
    deletePending: (id) => pending.delete(id),
    timeOutPending,
    failPending,
    dispatch,
    rejectOversized
  }
}
