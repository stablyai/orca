import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnJoin } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { CODEX_USER_MESSAGE_ORDINAL } from '../journal/codex-turn-ordinals'

export const MAX_CODEX_PENDING_DISPATCH_ECHOES = 256
export const MAX_CODEX_RECORDED_TURN_ENDS = 64

export function ensureDispatchEchoCapacity(
  armed: ReadonlyMap<string, { turnEnded?: true }>,
  forget: (id: string) => boolean
): boolean {
  if (armed.size < MAX_CODEX_PENDING_DISPATCH_ECHOES) {
    return true
  }
  for (const [id, entry] of armed) {
    if (entry.turnEnded) {
      return forget(id)
    }
  }
  return false
}

export type CodexExpectedDispatchReceipt = {
  threadId: string
  via: AgentJournalTurnJoin
  sequence: number
  turnId?: string
  /** A turn start's turns already running when it was written: Codex may steer it into one, and
   *  an echo in one of them joined that turn, which another send opened. */
  runningTurnIds?: readonly string[]
}

type CodexUserIdentity = Extract<AgentJournalItemIdentity, { provider: 'codex' }>

type DispatchArm = {
  expected?: CodexExpectedDispatchReceipt
  turn?: { threadId: string; turnId: string; via: AgentJournalTurnJoin }
}

type PendingEcho = {
  identity: CodexUserIdentity
  attempts: ReadonlyMap<string, { entry: DispatchArm; expected: CodexExpectedDispatchReceipt }>
}

const MAX_CODEX_SEEN_ECHOES = 2 * MAX_CODEX_PENDING_DISPATCH_ECHOES

/** Live correlation shares the dispatch entries; it never infers delivery from a missing item. */
export function createCodexDispatchReceiptCorrelation(
  armed: ReadonlyMap<string, DispatchArm>,
  nextSequence: () => number
) {
  const waiting = new Map<string, PendingEcho>()
  const seen = new Map<string, string | null>()
  const turnKey = (threadId: string, turnId: string) => JSON.stringify([threadId, turnId])
  // Each turn's first armed send echoed into it: the one that opened it.
  const firstEchoes = new Map<string, string>()
  // How each echoed send was taken, kept past its settling: a repeated echo (Codex sends the item's
  // start and completion) after a failed first write reads the same join.
  const echoedJoins = new Map<string, AgentJournalTurnJoin>()
  /** How an armed send was written: into a running turn (`steer`) or as a turn start. A start
   *  echoed (`echoTurnId`) into a turn already running when it was written joined it: `steer`. */
  const sentVia = (id: string, echoTurnId?: string): AgentJournalTurnJoin | null => {
    const entry = armed.get(id)
    const via = entry?.turn?.via ?? entry?.expected?.via ?? null
    // Echoed into a turn that was already running when the start was written: it joined it.
    return via === 'start' &&
      echoTurnId !== undefined &&
      entry?.expected?.runningTurnIds?.includes(echoTurnId)
      ? 'steer'
      : via
  }
  const belongsToTurn = (
    turn: { threadId: string; turnId: string },
    identity: CodexUserIdentity
  ): boolean => turn.threadId === identity.threadId && turn.turnId === identity.turnId

  const resolve = ({ identity, attempts }: PendingEcho): string | null | undefined => {
    let candidate: string | null = null
    let awaitingReply = false
    for (const [id, { entry, expected }] of attempts) {
      if (entry.expected !== expected) {
        continue
      }
      if (entry.turn) {
        if (!belongsToTurn(entry.turn, identity)) {
          continue
        }
        if (candidate !== null) {
          return null
        }
        candidate = id
      } else {
        awaitingReply = true
      }
    }
    if (awaitingReply) {
      return undefined
    }
    return candidate !== null && armed.get(candidate) === attempts.get(candidate)?.entry
      ? candidate
      : null
  }

  const remember = (key: string, id: string | null): void => {
    seen.set(key, id)
    if (seen.size > MAX_CODEX_SEEN_ECHOES) {
      const oldest = seen.keys().next().value
      if (oldest !== undefined) {
        seen.delete(oldest)
        waiting.delete(oldest)
      }
    }
  }

  return {
    sentVia,
    /** How a send was taken, read at its echo into a turn: a start echoed into a turn an earlier
     *  send's echo already opened joined it (`steer`), even when Orca never learned that turn's id
     *  (its start's reply timed out). Records the turn's first echoed send. */
    echoedVia: (id: string, threadId: string, turnId: string): AgentJournalTurnJoin | null => {
      const key = turnKey(threadId, turnId)
      const first = firstEchoes.get(key)
      if (first === undefined) {
        firstEchoes.set(key, id)
        if (firstEchoes.size > MAX_CODEX_PENDING_DISPATCH_ECHOES) {
          firstEchoes.delete(firstEchoes.keys().next().value ?? '')
        }
      }
      const via = sentVia(id, turnId) ?? echoedJoins.get(id) ?? null
      const taken = via === 'start' && first !== undefined && first !== id ? 'steer' : via
      if (taken !== null) {
        echoedJoins.set(id, taken)
        if (echoedJoins.size > MAX_CODEX_PENDING_DISPATCH_ECHOES) {
          echoedJoins.delete(echoedJoins.keys().next().value ?? '')
        }
      }
      return taken
    },
    /** Whether a turn/start still without its echo can have opened this turn. */
    mayHaveOpened: (threadId: string, turnId: string): boolean => {
      for (const { expected, turn } of armed.values()) {
        if (
          expected?.via === 'start' &&
          expected.threadId === threadId &&
          (!turn || (turn.threadId === threadId && turn.turnId === turnId))
        ) {
          return true
        }
      }
      return false
    },
    expect: (
      id: string,
      threadId: string,
      via: AgentJournalTurnJoin,
      turnId?: string,
      runningTurnIds?: readonly string[]
    ) => {
      const entry = armed.get(id)
      if (entry) {
        entry.expected = {
          threadId,
          via,
          sequence: nextSequence(),
          ...(turnId ? { turnId } : {}),
          ...(runningTurnIds?.length ? { runningTurnIds } : {})
        }
      }
    },
    receipt: (
      identity: CodexUserIdentity,
      itemId: string,
      clientId: string | null,
      sequence = Number.MAX_SAFE_INTEGER
    ) => {
      const key = JSON.stringify([identity.threadId, identity.turnId, itemId])
      if (clientId !== null) {
        waiting.delete(key)
        remember(key, clientId)
        return clientId
      }
      if (seen.has(key)) {
        return seen.get(key) ?? null
      }
      const attempts = new Map<
        string,
        { entry: DispatchArm; expected: CodexExpectedDispatchReceipt }
      >()
      const first = firstEchoes.get(turnKey(identity.threadId, identity.turnId))
      const opener = identity.ordinal === CODEX_USER_MESSAGE_ORDINAL
      for (const [id, entry] of armed) {
        const { expected, turn } = entry
        if (
          expected?.threadId !== identity.threadId ||
          expected.sequence > sequence ||
          (turn && !belongsToTurn(turn, identity)) ||
          (!turn && expected.turnId && expected.turnId !== identity.turnId)
        ) {
          continue
        }
        const starts =
          sentVia(id, identity.turnId) === 'start' && (first === undefined || first === id)
        if (starts === opener) {
          attempts.set(id, { entry, expected })
        }
      }
      const echo = { identity, attempts }
      const id = resolve(echo)
      remember(key, id ?? null)
      if (id === undefined) {
        // A timeout leaves a possible owner until exact evidence, refusal or teardown. Sweep
        // the oldest echo at the cap so a lost reply cannot retain an unbounded history.
        waiting.set(key, echo)
        if (waiting.size > MAX_CODEX_RECORDED_TURN_ENDS) {
          const oldest = waiting.keys().next().value
          if (oldest !== undefined) {
            waiting.delete(oldest)
          }
        }
      }
      return id ?? null
    },
    *takeReady() {
      for (const [key, echo] of waiting) {
        const id = resolve(echo)
        if (id === undefined) {
          continue
        }
        waiting.delete(key)
        if (id !== null) {
          remember(key, id)
          yield { id, identity: echo.identity }
        }
      }
    },
    clear: () => {
      waiting.clear()
      seen.clear()
      firstEchoes.clear()
      echoedJoins.clear()
    }
  }
}

export function readCodexDispatchEcho(
  item: { type: string; id: string } & Record<string, unknown>,
  identity: AgentJournalItemIdentity,
  echoes?: Pick<ReturnType<typeof createCodexDispatchReceiptCorrelation>, 'receipt'>,
  event?: { params: unknown; dispatchSequenceAtReceipt?: number }
): { clientMessageId: string; providerIdentity: AgentJournalItemIdentity } | null {
  if (item.type !== 'userMessage' || identity.provider !== 'codex') {
    return null
  }
  const clientId =
    typeof item.clientId === 'string' && item.clientId.length > 0 ? item.clientId : null
  const clientMessageId =
    echoes && (!event || readCodexTurnId(event.params))
      ? echoes.receipt(identity, item.id, clientId, event?.dispatchSequenceAtReceipt)
      : clientId
  return typeof clientMessageId === 'string' && clientMessageId.length > 0
    ? { clientMessageId, providerIdentity: identity }
    : null
}
