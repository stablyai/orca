import type { AcpInstructionsLaunch } from './acp-instructions'
import { AcpRequestTimeoutError } from '../transport/acp-errors'
import {
  abortSignalReason,
  isAbortSignalReason,
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'

/** Bounds one hooked session open: a hung agent process must not hold what the hook placed
 *  forever — for vibe the folder slot chain is shared through the filesystem-root slot. Opens
 *  without a hook keep waiting as long as the caller's signal allows. */
export const ACP_SESSION_OPEN_TIMEOUT_MS = 60_000

export type AcpSessionOpenOptions = {
  signal?: AbortSignal
  /** Defaults to ACP_SESSION_OPEN_TIMEOUT_MS; only hooked opens are bounded. */
  timeoutMs?: number
}

/** Opens a session with what `aroundSessionOpen` places there for the open. A failed undo never
 *  fails the open: an accepted reopen must not be replaced by a new session over it. On `signal`
 *  abort — before the call, while the hook places its file, or while the open runs — the open is
 *  abandoned and the undo still runs, so a wedged start releases its folder slot instead of
 *  blocking later opens in the same folder. A hooked open that only hits the timeout is reported
 *  as a provider request timeout, which the reopen path must not replace with a new session. */
export async function withAcpSessionOpen<T>(
  launch: Pick<AcpInstructionsLaunch, 'aroundSessionOpen'>,
  cwd: string,
  open: () => Promise<T>,
  options?: AcpSessionOpenOptions
): Promise<T> {
  const { signal, timeoutMs = ACP_SESSION_OPEN_TIMEOUT_MS } = options ?? {}
  const bounded = launch.aroundSessionOpen
    ? AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(timeoutMs)])
    : signal
  throwIfSignalAborted(bounded)
  // The caller's own cancel always wins, even when the bound fired in the same window: report a
  // branded timeout only when the rejection IS the bound's abort, not a real error that raced it.
  const rethrow = (error: unknown): never => {
    if (signal?.aborted) {
      throw abortSignalReason(signal)
    }
    throw isAbortSignalReason(bounded, error)
      ? new AcpRequestTimeoutError('session open', timeoutMs)
      : error
  }
  const around = Promise.resolve(launch.aroundSessionOpen?.(cwd, bounded))
  let undo: (() => Promise<void>) | undefined
  try {
    undo = await waitForPromiseWithSignal(around, bounded)
  } catch (error) {
    // Abandoned while the hook was still placing its file: undo it if the hook finishes anyway.
    void around.then(
      (late) => late?.().catch(() => undefined),
      () => undefined
    )
    return rethrow(error)
  }
  try {
    const opening = open()
    // Keep a rejection of the abandoned open from surfacing as unhandled.
    opening.catch(() => undefined)
    return await waitForPromiseWithSignal(opening, bounded)
  } catch (error) {
    return rethrow(error)
  } finally {
    // A failed undo never fails the open; a hung one is bounded like the open itself.
    if (undo) {
      await waitForPromiseWithSignal(undo(), AbortSignal.timeout(timeoutMs)).catch((error) => {
        console.warn('[acp] removing what a session open placed failed', error)
      })
    }
  }
}
