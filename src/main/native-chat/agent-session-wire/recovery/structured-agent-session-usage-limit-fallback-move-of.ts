// Tells a bot run whose turn hit a usage limit whether its chat moved, or will move, to a fallback agent.
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import { attemptIdentity } from './structured-agent-session-usage-limit-chain'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import {
  hasNextFallbackAgent,
  isMovableCut
} from './structured-agent-session-usage-limit-fallback-cut'

export type UsageLimitFallbackAttempt = {
  identity: string
  count: number
  at: number
  sent?: true
  /** The sent move, which its agent switch may still refuse after the send was taken. */
  sentMove?: { clientMessageId: string; entry: string; agent: string; sameAgent?: true }
  /** Entries whose move this cut's host refused; the next attempt tries the one after them. */
  refused?: readonly string[]
}

/** Tries a few times, one minute apart, before the chat is left to wait out its limit as before. */
export const FALLBACK_MAX_ATTEMPTS = 3
export const FALLBACK_RETRY_MS = 60_000

/** 'none': this cut is not one to move on, so the usual continue applies. 'sent' or 'waiting':
 *  the move is made or in the making, and nothing else should send for this cut. */
export type UsageLimitFallbackOutcome = 'none' | 'sent' | 'waiting'

export function failedAttempt(
  deps: Pick<UsageLimitContinueDeps, 'publish'>,
  attempts: Map<string, UsageLimitFallbackAttempt>,
  id: string,
  attempt: UsageLimitFallbackAttempt
): UsageLimitFallbackOutcome {
  attempts.set(id, attempt)
  deps.publish(id)
  return attempt.count >= FALLBACK_MAX_ATTEMPTS ? 'none' : 'waiting'
}

/** 'moved': the move for that turn was sent as `clientMessageId`. 'due': a move may still come.
 *  'none': no move comes for that turn. */
export type UsageLimitFallbackMoveOf =
  | { kind: 'moved'; clientMessageId: string }
  | { kind: 'due' }
  | { kind: 'none' }

/** Kept for the moves made lately, so a long-lived host never grows it without bound. */
const MAX_REMEMBERED_MOVES = 500

const moveKey = (id: string, turnItemId: string): string => JSON.stringify([id, turnItemId])

/** The moves chats made, each by the turn whose cut it continued: a later move of the same chat
 *  keeps an earlier one a run may still follow. */
export class UsageLimitFallbackMoves {
  private readonly moves = new Map<string, string>()

  note(id: string, turnItemId: string, clientMessageId: string): void {
    const key = moveKey(id, turnItemId)
    this.moves.delete(key)
    this.moves.set(key, clientMessageId)
    if (this.moves.size > MAX_REMEMBERED_MOVES) {
      const oldest = this.moves.keys().next().value
      if (oldest !== undefined) {
        this.moves.delete(oldest)
      }
    }
  }

  sentFor(id: string, turnItemId: string): string | undefined {
    return this.moves.get(moveKey(id, turnItemId))
  }

  clear(): void {
    this.moves.clear()
  }
}

export async function usageLimitFallbackMoveOf(args: {
  deps: UsageLimitContinueDeps
  cold: UsageLimitColdCuts
  moves: UsageLimitFallbackMoves
  activeCut: (id: string, read: HostUsageLimitCut | null) => HostUsageLimitCut | null
  attempts: ReadonlyMap<string, UsageLimitFallbackAttempt>
  id: string
  turnItemId: string
}): Promise<UsageLimitFallbackMoveOf> {
  const { deps, cold, moves, id, turnItemId } = args
  const sent = moves.sentFor(id, turnItemId)
  if (sent) {
    return { kind: 'moved', clientMessageId: sent }
  }
  if (!deps.host.usageLimitProviderFallback) {
    return { kind: 'none' }
  }
  const raw = deps.sessions.has(id)
    ? await deps.readLoadedCut(id)
    : await cold.readForSweep(id, true)
  // The move may have been sent while the cut was read.
  const sentSince = moves.sentFor(id, turnItemId)
  if (sentSince) {
    return { kind: 'moved', clientMessageId: sentSince }
  }
  const cut = raw === 'unreadable' || raw?.signedOut ? null : args.activeCut(id, raw)
  const record = deps.host.store.getRecord(id)
  if (!cut || cut.turnItemId !== turnItemId || !record || !isMovableCut(deps, record, cut)) {
    return { kind: 'none' }
  }
  const prior = args.attempts.get(id)
  const same = prior?.identity === attemptIdentity(cut) ? prior : undefined
  if (same?.sent) {
    // Sent, though its id was never confirmed: the run cannot follow a move it cannot name.
    return { kind: 'none' }
  }
  return (same?.count ?? 0) < FALLBACK_MAX_ATTEMPTS && hasNextFallbackAgent(deps, id, same?.refused)
    ? { kind: 'due' }
    : { kind: 'none' }
}
