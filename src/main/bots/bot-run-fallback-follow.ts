// A run whose turn hit a usage limit, crashed or hung follows its chat to the fallback agent that takes the work on.
import type { UsageLimitFallbackMoveOf } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-fallback-move-of'

export type RunFallbackHost = {
  usageLimitContinue?: {
    fallback: { moveOf(id: string, turnItemId: string): Promise<UsageLimitFallbackMoveOf> }
  }
}

/** How long a run waits for a due move before it follows the usual continue; the chat may still move later. */
export const RUN_FALLBACK_WAIT_MS = 10 * 60_000
/** A refused or postponed move changes no journal row, so a waiting run asks again this often. */
export const RUN_FALLBACK_RECHECK_MS = 10_000

/** The move that the end of `turnItemId` led to; an unreadable answer is none. */
export async function runFallbackMove(
  host: RunFallbackHost | null,
  sessionId: string,
  turnItemId: string
): Promise<Exclude<UsageLimitFallbackMoveOf, { kind: 'none' }> | null> {
  const move = await host?.usageLimitContinue?.fallback
    .moveOf(sessionId, turnItemId)
    .catch(() => null)
  return move && move.kind !== 'none' ? move : null
}

/** Tracks one run's wait for its chat's move. */
export function createRunFallbackWait(options: {
  now?: () => number
  waitMs?: number
  recheckMs?: number
  wake: () => void
}) {
  const now = options.now ?? Date.now
  let since: number | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = (): void => {
    clearTimeout(timer)
    timer = undefined
  }
  return {
    /** A move is due: false once the run has waited long enough for it. */
    due(): boolean {
      since ??= now()
      if (now() - since >= (options.waitMs ?? RUN_FALLBACK_WAIT_MS)) {
        return false
      }
      stop()
      timer = setTimeout(options.wake, options.recheckMs ?? RUN_FALLBACK_RECHECK_MS)
      timer.unref?.()
      return true
    },
    /** The run follows a new turn: a later limit waits afresh. */
    restart(): void {
      since = undefined
      stop()
    },
    stop
  }
}
