import { textGenerationFailure } from '../../../shared/text-generation/text-generation-failure-copy'
import type {
  InternalTextGenerationResult,
  TextGenerationOperation
} from '../source-control-text-generation-types'

const cancelTokensByLane = new Map<string, () => void>()

/** `laneId` separates runs that share an operation and cwd, so canceling one never reaches another. */
export function localGenerationLaneKey(
  operation: TextGenerationOperation,
  cwd: string,
  laneId?: string
): string {
  const key = `${operation}:local:${cwd}`
  return laneId ? `${key}\0${laneId}` : key
}

export function cancelLocalGeneration(
  operation: TextGenerationOperation,
  cwd: string,
  laneId?: string
): void {
  cancelTokensByLane.get(localGenerationLaneKey(operation, cwd, laneId))?.()
}

export function cancelLocalNaming(cwd: string): void {
  const baseKeys = [
    localGenerationLaneKey('branch-name', cwd),
    localGenerationLaneKey('conversation-name', cwd)
  ]
  for (const [laneKey, cancel] of cancelTokensByLane) {
    if (baseKeys.some((base) => laneKey === base || laneKey.startsWith(`${base}\0`))) {
      cancel()
    }
  }
}

export function setLocalGenerationCancelToken(laneKey: string, cancel: () => void): void {
  cancelTokensByLane.set(laneKey, cancel)
}

export function clearLocalGenerationCancelToken(laneKey: string, cancel: () => void): void {
  if (cancelTokensByLane.get(laneKey) === cancel) {
    cancelTokensByLane.delete(laneKey)
  }
}

export const CANCELED_GENERATION_RESULT = {
  success: false,
  error: 'Generation canceled.',
  canceled: true
} as const

/** Holds the lane's cancel token across pre-spawn awaits; a spawned agent replaces it with its own kill token. */
export function runCancelableLocalGeneration<T>(
  operation: TextGenerationOperation,
  cwd: string,
  run: (isCanceled: () => boolean, signal: AbortSignal) => Promise<T>,
  laneId?: string
): Promise<T | typeof CANCELED_GENERATION_RESULT>
export function runCancelableLocalGeneration<T>(
  operation: TextGenerationOperation,
  cwd: string,
  run: (isCanceled: () => boolean, signal: AbortSignal) => Promise<T>,
  laneId: string | undefined,
  timeoutMs: number
): Promise<T | InternalTextGenerationResult>
export function runCancelableLocalGeneration<T>(
  operation: TextGenerationOperation,
  cwd: string,
  run: (isCanceled: () => boolean, signal: AbortSignal) => Promise<T>,
  laneId?: string,
  timeoutMs?: number
): Promise<T | InternalTextGenerationResult> {
  const laneKey = localGenerationLaneKey(operation, cwd, laneId)
  const canceled = new AbortController()
  const timedOut = timeoutMs === undefined ? null : new AbortController()
  const signal = timedOut ? AbortSignal.any([canceled.signal, timedOut.signal]) : canceled.signal
  const settledEarly = Promise.withResolvers<InternalTextGenerationResult>()
  const cancel = (): void => {
    canceled.abort()
    settledEarly.resolve(CANCELED_GENERATION_RESULT)
  }
  const timer =
    timedOut && timeoutMs !== undefined
      ? setTimeout(() => {
          timedOut.abort()
          settledEarly.resolve({
            success: false,
            ...textGenerationFailure('timedOut', { seconds: timeoutMs / 1000 })
          })
        }, timeoutMs)
      : undefined
  setLocalGenerationCancelToken(laneKey, cancel)
  // Start `run` in this tick, as callers always had it; only its failures go through the promise.
  const attempt = new Promise<T>((resolve) =>
    resolve(run(() => canceled.signal.aborted, signal))
  ).catch((error: unknown) => {
    if (canceled.signal.aborted) {
      return CANCELED_GENERATION_RESULT
    }
    if (timedOut?.signal.aborted && timeoutMs !== undefined) {
      return {
        success: false as const,
        ...textGenerationFailure('timedOut', { seconds: timeoutMs / 1000 })
      }
    }
    throw error
  })
  return Promise.race([attempt, settledEarly.promise]).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
    clearLocalGenerationCancelToken(laneKey, cancel)
  })
}
