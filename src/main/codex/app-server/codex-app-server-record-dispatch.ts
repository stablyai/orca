import type { NdjsonRejectedRecord } from '../../../shared/json-stream/main-process-ndjson-framer'
import type { CodexAppServerConnectionHandlers } from './codex-app-server-connection-types'
import {
  CodexAppServerFrameSizeError,
  oversizedLineError
} from './codex-app-server-frame-size-error'
import { isProviderRecord } from '../../provider-process/provider-json-record'
import { withProviderRequestTimeout } from '../../provider-process/provider-request-timeout'
import {
  CodexAppServerRequestError,
  CodexAppServerTimeoutError
} from './codex-app-server-request-error'
import {
  CodexAppServerUnsupportedError,
  isCodexMethodNotFoundError
} from './codex-app-server-session'
import {
  classifyJsonRpcPrefix,
  type JsonRpcPrefix
} from '../../../shared/json-stream/json-rpc-record-prefix'

const OVERSIZED_REQUEST_ERROR_CODE = -32001
const MAX_REMEMBERED_TIMEOUTS = 64
export const DEFAULT_CODEX_REQUEST_TIMEOUT_MS = 30_000

export type CodexPendingRequest = {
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
  request: (
    method: string,
    params: Record<string, unknown> | undefined,
    options: { timeoutMs?: number | null; onReply?: (result?: unknown) => void },
    write: (payload: Record<string, unknown>) => void
  ) => Promise<unknown>
  failPending: (error: Error) => void
  dispatch: (message: Record<string, unknown>) => void
  rejectOversized: (rejected: NdjsonRejectedRecord & { kind: 'line-too-long' }) => void
} {
  const pending = new Map<number, CodexPendingRequest>()
  const timedOutMethods = new Map<number, string>()
  let highestIssued = -1
  // A reattached agent already saw the last app's requests.
  let nextRequestId = (input.previousAppRequestsThrough ?? 0) + 1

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
    if (!waiter && message.id <= (input.previousAppRequestsThrough ?? 0)) {
      return
    }
    if (!waiter) {
      // Late/unmatched replies belong in diagnostics; no waiting call can interpret them.
      const timedOutMethod = timedOutMethods.get(message.id)
      timedOutMethods.delete(message.id)
      const error = isProviderRecord(message.error) ? message.error.message : undefined
      console.warn(
        timedOutMethod
          ? `[codex-app-server] late reply to ${timedOutMethod} after timeout (id ${message.id})`
          : `[codex-app-server] reply with no waiting request (id ${message.id})`,
        ...(typeof error === 'string' ? [error] : [])
      )
      return
    }
    pending.delete(message.id)
    clearTimeout(waiter.timer)
    const error = message.error
    waiter.onReply?.(isProviderRecord(error) ? undefined : message.result)
    if (isProviderRecord(error)) {
      const detail = typeof error.message === 'string' ? error.message : 'unknown error'
      waiter.reject(
        isCodexMethodNotFoundError(error)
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
        waiter.reject(
          new CodexAppServerFrameSizeError(
            waiter.method,
            rejected.observedBytes,
            rejected.maxLineBytes
          )
        )
      } else if (classification.id <= highestIssued) {
        // Ids only grow, so this answers a request that timed out; dropped like any late reply.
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
    request: (method, params, options, write) => {
      const id = nextRequestId++
      highestIssued = id
      const timeoutMs =
        options.timeoutMs === undefined ? DEFAULT_CODEX_REQUEST_TIMEOUT_MS : options.timeoutMs
      return new Promise<unknown>((resolve, reject) => {
        // Null requests are bounded by their caller.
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
        pending.set(id, { method, resolve, reject, timer, onReply: options.onReply })
        try {
          write(params === undefined ? { method, id } : { method, id, params })
        } catch (error) {
          pending.delete(id)
          clearTimeout(timer)
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      })
    },
    failPending,
    dispatch,
    rejectOversized
  }
}
