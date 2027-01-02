// Tells a bot run whose turn hit a usage limit whether its chat moved, or will move, to a fallback agent.
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import { attemptIdentity } from './structured-agent-session-usage-limit-chain'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import {
  isMovableCut,
  nextFallbackEntry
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

/** 'moved': the move for that turn was sent as `clientMessageId` and runs on its agent, `sameAgent`
 *  when only the model is known to have changed. 'due': a
 *  move may still come, or its agent switch is still pending. 'none': no move comes for that turn. */
export type UsageLimitFallbackMoveOf =
  | { kind: 'moved'; clientMessageId: string; sameAgent?: true }
  | { kind: 'due' }
  | { kind: 'none' }

/** A sent move: its send, the agent it switches to and its fallback entry. */
type UsageLimitSentMove = NonNullable<UsageLimitFallbackAttempt['sentMove']>

/** Kept for the moves made lately, so a long-lived host never grows it without bound. */
const MAX_REMEMBERED_MOVES = 500

/** `unconfirmed`: its send threw, so the journal says whether it was made at all. */
type NotedMove = UsageLimitSentMove & { switched?: true; unconfirmed?: true }

const moveKey = (id: string, turnItemId: string): string => JSON.stringify([id, turnItemId])

/** The moves chats made, each by the turn whose cut it continued: a later move of the same chat
 *  keeps an earlier one a run may still follow. A replacement after a refused switch takes its place. */
export class UsageLimitFallbackMoves {
  private readonly moves = new Map<string, NotedMove>()

  note(id: string, turnItemId: string, move: NotedMove): void {
    const key = moveKey(id, turnItemId)
    this.moves.delete(key)
    this.moves.set(key, { ...move })
    if (this.moves.size > MAX_REMEMBERED_MOVES) {
      const oldest = this.moves.keys().next().value
      if (oldest !== undefined) {
        this.moves.delete(oldest)
      }
    }
  }

  sentFor(id: string, turnItemId: string): NotedMove | undefined {
    return this.moves.get(moveKey(id, turnItemId))
  }

  /** The move's agent ran the chat once: a later move of that chat never makes it pending again. */
  switched(id: string, turnItemId: string, clientMessageId: string): void {
    const move = this.moves.get(moveKey(id, turnItemId))
    if (move?.clientMessageId === clientMessageId) {
      move.switched = true
    }
  }

  clear(): void {
    this.moves.clear()
  }
}

type MoveOfArgs = {
  deps: UsageLimitContinueDeps
  cold: UsageLimitColdCuts
  moves: UsageLimitFallbackMoves
  activeCut: (id: string, read: HostUsageLimitCut | null) => HostUsageLimitCut | null
  attempts: ReadonlyMap<string, UsageLimitFallbackAttempt>
  id: string
  turnItemId: string
}

/** Whether a sent move's agent switch committed, was refused, or is still pending, or 'unsent' for
 *  one that never reached the journal. Its own send says so too, as the chat may have moved on past its agent before this read. */
async function sentMoveState(
  args: MoveOfArgs,
  move: NotedMove
): Promise<'switched' | 'refused' | 'pending' | 'unsent'> {
  const { deps, moves, id, turnItemId } = args
  if (
    !move.switched &&
    move.unconfirmed &&
    (await deps.moveSubmitted?.(id, move.clientMessageId)) === false
  ) {
    return 'unsent'
  }
  // Its agent already runs the chat, so only its send can say it was refused or taken.
  if (move.sameAgent && (await deps.moveRefused?.(id, move.clientMessageId))) {
    return 'refused'
  }
  if (
    move.switched ||
    (!move.sameAgent && deps.host.store.getRecord(id)?.provider === move.agent) ||
    (await deps.moveTaken?.(id, move.clientMessageId))
  ) {
    moves.switched(id, turnItemId, move.clientMessageId)
    return 'switched'
  }
  return (await deps.moveRefused?.(id, move.clientMessageId)) ? 'refused' : 'pending'
}

export async function usageLimitFallbackMoveOf(
  args: MoveOfArgs
): Promise<UsageLimitFallbackMoveOf> {
  const { deps, cold, moves, id, turnItemId } = args
  const sent = moves.sentFor(id, turnItemId)
  const sentState = sent ? await sentMoveState(args, sent) : undefined
  if (sent && sentState === 'switched') {
    return { kind: 'moved', clientMessageId: sent.clientMessageId, sameAgent: sent.sameAgent }
  }
  if (sentState === 'pending') {
    return { kind: 'due' }
  }
  const fallback = deps.host.usageLimitProviderFallback
  if (!fallback) {
    return { kind: 'none' }
  }
  // A restart forgets the moves above; the run follows a recorded one unless its send was refused.
  const session = sent ? undefined : deps.host.store.getRecord(id)
  const recorded = session ? fallback.movedOn?.(session, turnItemId) : undefined
  if (recorded && !(await deps.moveRefused?.(id, recorded))) {
    return { kind: 'moved', clientMessageId: recorded }
  }
  const raw = deps.sessions.has(id)
    ? await deps.readLoadedCut(id)
    : await cold.readForSweep(id, true)
  // A move, or its replacement after a refused switch, may have been sent while the cut was read.
  const sentSince = moves.sentFor(id, turnItemId)
  if (sentSince && sentSince.clientMessageId !== sent?.clientMessageId) {
    const state = await sentMoveState(args, sentSince)
    return state === 'switched'
      ? {
          kind: 'moved',
          clientMessageId: sentSince.clientMessageId,
          sameAgent: sentSince.sameAgent
        }
      : { kind: 'due' }
  }
  const cut = raw === 'unreadable' || raw?.signedOut ? null : args.activeCut(id, raw)
  const record = deps.host.store.getRecord(id)
  if (!cut || cut.turnItemId !== turnItemId || !record || !isMovableCut(deps, record, cut)) {
    return { kind: 'none' }
  }
  const prior = args.attempts.get(id)
  const same = prior?.identity === attemptIdentity(cut) ? prior : undefined
  const settled = sent && same?.sentMove?.clientMessageId === sent.clientMessageId
  if (same?.sent && !settled) {
    // Sent, though its id was never confirmed: the run cannot follow a move it cannot name.
    return { kind: 'none' }
  }
  // A refused switch counts as that entry refused, so the next attempt tries the one after it;
  // a send that was never made tries the same one again.
  const refused =
    settled && sentState === 'refused' ? [...(same.refused ?? []), sent.entry] : same?.refused
  return (same?.count ?? 0) < FALLBACK_MAX_ATTEMPTS && nextFallbackEntry(deps, record, cut, refused)
    ? { kind: 'due' }
    : { kind: 'none' }
}
