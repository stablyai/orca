import type { Query } from '@anthropic-ai/claude-agent-sdk'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'

export class ClaudeControlRequestError extends Error {
  constructor(
    readonly subtype: string,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'ClaudeControlRequestError'
  }
}

export const CLAUDE_DEFAULT_REQUEST_TIMEOUT_MS = 30_000

/** A timeout leaves the request outcome unknown; the CLI may still apply it. */
export class ClaudeControlRequestTimeoutError extends Error {
  constructor(readonly subtype: string) {
    super(`claude ${subtype} request timed out`)
    this.name = 'ClaudeControlRequestTimeoutError'
  }
}

// Exact SDK error used to distinguish query closure from CLI rejection.
export const QUERY_CLOSED_MESSAGE = 'Query closed before response received'

/** What the control surface asks of a query: the SDK's own, or a kept agent's over the relay. */
export type ClaudeControlQuery = Pick<
  Query,
  | 'setModel'
  | 'setPermissionMode'
  | 'applyFlagSettings'
  | 'stopTask'
  | 'backgroundTasks'
  | 'supportedModels'
  | 'mcpServerStatus'
  | 'initializationResult'
  | 'getContextUsage'
  | 'reconnectMcpServer'
  | 'toggleMcpServer'
>

export function isClaudeQueryClosed(error: unknown): boolean {
  return error instanceof Error && error.message === QUERY_CLOSED_MESSAGE
}

/** `admits` is asked as the SDK call runs; false withholds the request. */
export type ClaudeControlOptions = {
  timeoutMs?: number
  admits?: () => boolean
  signal?: AbortSignal
}

type SignalScopedClaudeQuery = {
  withControlSignal: <T>(signal: AbortSignal, run: () => Promise<T>) => Promise<T>
}

function isSignalScopedClaudeQuery(query: unknown): query is SignalScopedClaudeQuery {
  return (
    typeof query === 'object' &&
    query !== null &&
    'withControlSignal' in query &&
    typeof query.withControlSignal === 'function'
  )
}

export function invokeClaudeQueryControl<T>(
  query: unknown,
  signal: AbortSignal | undefined,
  run: () => Promise<T>
): Promise<T> {
  return signal && isSignalScopedClaudeQuery(query) ? query.withControlSignal(signal, run) : run()
}

// Orca owns the deadline; null disables it. Query closure remains a transport failure.
export function runClaudeControl<T>(
  subtype: string,
  run: (signal?: AbortSignal) => Promise<T>,
  timeoutMs: number | null = CLAUDE_DEFAULT_REQUEST_TIMEOUT_MS,
  callerSignal?: AbortSignal
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  const controller = timeoutMs !== null || callerSignal !== undefined ? new AbortController() : null
  let onCallerAbort: (() => void) | null = null
  let rejectAbort: ((error: unknown) => void) | null = null
  const abortPromise =
    callerSignal !== undefined
      ? new Promise<never>((_resolve, reject) => {
          rejectAbort = reject
        })
      : null
  const abortFromCaller = (): void => {
    const reason: unknown =
      callerSignal?.reason instanceof Error
        ? callerSignal.reason
        : new ClaudeControlRequestError(subtype, 'aborted')
    controller?.abort(reason)
    rejectAbort?.(reason)
  }
  if (callerSignal) {
    if (callerSignal.aborted) {
      abortFromCaller()
    } else {
      onCallerAbort = abortFromCaller
      callerSignal.addEventListener('abort', onCallerAbort, { once: true })
    }
  }
  const request = Promise.resolve()
    .then(() => {
      if (controller?.signal.aborted) {
        throw controller.signal.reason
      }
      return run(controller?.signal)
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      if (
        error instanceof ClaudeControlRequestError ||
        error instanceof ClaudeControlRequestTimeoutError ||
        message === QUERY_CLOSED_MESSAGE
      ) {
        throw error
      }
      // SDK tags only its own transport failures; untagged errors carry Claude's answer for Details.
      const answered =
        error instanceof Error && !('errorClass' in error && typeof error.errorClass === 'string')
      throw withProviderDiagnostic(
        new ClaudeControlRequestError(subtype, message, { cause: error }),
        answered ? providerDiagnostic(message, 'log') : undefined
      )
    })
  const racers: Promise<T>[] = [request]
  if (timeoutMs !== null) {
    racers.push(
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const timeoutError = new ClaudeControlRequestTimeoutError(subtype)
          controller?.abort(timeoutError)
          reject(timeoutError)
        }, timeoutMs)
        timer.unref?.()
      })
    )
  }
  if (abortPromise) {
    racers.push(abortPromise)
  }
  const settled = racers.length === 1 ? request : Promise.race(racers)
  return settled.finally(() => {
    if (timer) {
      clearTimeout(timer)
    }
    if (callerSignal && onCallerAbort) {
      callerSignal.removeEventListener('abort', onCallerAbort)
    }
  })
}
