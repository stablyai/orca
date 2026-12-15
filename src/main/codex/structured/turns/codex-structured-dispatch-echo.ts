import {
  DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED,
  DISPATCH_DOUBT_PROVIDER_IDLE
} from '../../../native-chat/agent-session-journal/projection/journal-dispatch-doubt-reasons'
import {
  createCodexDispatchReceiptCorrelation,
  ensureDispatchEchoCapacity,
  MAX_CODEX_RECORDED_TURN_ENDS,
  type CodexExpectedDispatchReceipt
} from './codex-dispatch-receipt-correlation'
import type { ProviderDiagnostic } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnJoin } from '../../../../shared/agent-session/journal/agent-session-journal-types'

export {
  MAX_CODEX_PENDING_DISPATCH_ECHOES,
  MAX_CODEX_RECORDED_TURN_ENDS
} from './codex-dispatch-receipt-correlation'

export type CodexTurnEnd =
  | { status: 'completed' }
  | { status: 'interrupted' }
  | { status: 'failed'; detail?: ProviderDiagnostic; notSignedIn?: true }

export type CodexDispatchRequestOrigin = {
  requestedAt: number
  sequence: number
}

/** Key by client message ID: coalesced sends share turns and can echo out of order. */
export type CodexDispatchEchoes = {
  /** Receipt order of provider replies and notifications. */
  tick: () => number
  /** Record an answer or timeout that names no turn. */
  answered: (clientMessageId: string, at: number) => void
  /** Only status received after a no-turn answer determines whether that send is held. */
  observeStatus: (active: boolean | null) => void
  /** Sends awaiting admission to a published turn; exact echoes remain independently armed. */
  heldSends: () => ReadonlySet<string>
  /** False at capacity preserves older pending sends. */
  arm: (clientMessageId: string, requestedAt?: number) => boolean
  expect: ReturnType<typeof createCodexDispatchReceiptCorrelation>['expect']
  receipt: ReturnType<typeof createCodexDispatchReceiptCorrelation>['receipt']
  /** How an armed send was written: into a running turn (`steer`) or as a turn start. A start
   *  echoed (`echoTurnId`) into a turn already running when it was written joined it: `steer`. */
  sentVia: (clientMessageId: string, echoTurnId?: string) => AgentJournalTurnJoin | null
  echoedVia: ReturnType<typeof createCodexDispatchReceiptCorrelation>['echoedVia']
  /** True once, for a send this session armed and has not yet settled. */
  settle: (clientMessageId: string) => boolean
  /** Drops an armed send whose write never reached the provider. */
  disarm: (clientMessageId: string) => void
  /** Return an already-recorded turn end and settle the send if that end requires it. */
  bindTurn: (
    clientMessageId: string,
    threadId: string,
    turnId: string,
    via: AgentJournalTurnJoin,
    answeredAt?: number
  ) => CodexTurnEnd | null
  /** Latest answered turn eligible for its first open wait. */
  answeredUnopenedTurn: (threadId: string, openTurnIds: ReadonlySet<string>) => string | null
  /** Mark a timed-out open wait so later sends do not wait again. */
  leftUnopened: (threadId: string, turnId: string) => void
  opened: (threadId: string, turnId: string) => void
  /** The turn's admitted journal writes landed; receipt observation alone cannot release work. */
  published: (threadId: string, turnId: string) => void
  /** An error naming a never-opened turn counts as its end. */
  hasOpened: (threadId: string, turnId: string) => boolean
  /** Latest answered turn still unopened after its wait was exhausted. */
  answeredTurnLeftUnopened: (threadId: string, openTurnIds: ReadonlySet<string>) => string | null
  /** Retain completed sends for late receipt correlation. */
  endTurn: (threadId: string, turnId: string, end: CodexTurnEnd) => void
  /** Submission origin retained while the send remains armed. */
  requestOrigin: (clientMessageId: string) => CodexDispatchRequestOrigin | null
  /** A turn/start reply named the turn this send opened, recorded at reply receipt. */
  repliedTurn: (clientMessageId: string, threadId: string, turnId: string) => void
  /** Earliest armed send whose turn/start reply named this turn; hook-refused prompts never echo. */
  turnOpener: (
    threadId: string,
    turnId: string
  ) => { clientMessageId: string; requestOrigin: CodexDispatchRequestOrigin } | null
  latestSequence: () => number
  clear: () => void
  readonly size: number
}

export function createCodexDispatchEchoes(
  onHeldChange?: () => void,
  onReceipt?: (clientMessageId: string, identity: AgentJournalItemIdentity) => void,
  onDoubt?: (clientMessageId: string, reason: string) => void
): CodexDispatchEchoes {
  const armed = new Map<
    string,
    {
      requestedAt: number | null
      sequence: number
      turn?: { threadId: string; turnId: string; via: AgentJournalTurnJoin }
      openedTurn?: { threadId: string; turnId: string }
      answeredAt?: number
      turnEnded?: true
      doubtSettled?: true
      expected?: CodexExpectedDispatchReceipt
    }
  >()
  let clock = 0
  let status: { active: boolean | null; at: number } | null = null
  let idleAt = 0
  const settleDoubt = (id: string): void => {
    const entry = armed.get(id)
    if (!entry || entry.doubtSettled || entry.answeredAt === undefined) {
      return
    }
    if (entry.turn ? !entry.turnEnded : idleAt <= entry.answeredAt) {
      return
    }
    entry.doubtSettled = true
    onDoubt?.(
      id,
      entry.turn ? DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED : DISPATCH_DOUBT_PROVIDER_IDLE
    )
  }
  const publishedTurns = new Set<string>()
  const heldSends = (): Set<string> =>
    new Set(
      [...armed].flatMap(([clientMessageId, entry]) =>
        entry.answeredAt === undefined ||
        (entry.turn
          ? entry.turnEnded !== true &&
            !publishedTurns.has(turnKey(entry.turn.threadId, entry.turn.turnId))
          : status?.active === true && status.at > entry.answeredAt)
          ? [clientMessageId]
          : []
      )
    )
  const reporting = <T>(change: () => T): T => {
    if (!onHeldChange) {
      return change()
    }
    const before = [...heldSends()].join('\n')
    const result = change()
    if ([...heldSends()].join('\n') !== before) {
      onHeldChange()
    }
    return result
  }
  let nextSequence = 0
  const receiptCorrelation = createCodexDispatchReceiptCorrelation(armed, () => nextSequence++)
  const forgetReceipt = (id: string): boolean => {
    const entry = armed.get(id)
    if (entry) {
      // Only a proved receipt or unwritten request rules this attempt out of deferred echoes.
      delete entry.expected
    }
    return armed.delete(id)
  }
  const settleReadyReceipts = (): void => {
    for (const { id, identity } of receiptCorrelation.takeReady()) {
      // The callback reads how the request was written before forgetting it.
      onReceipt?.(id, identity)
      forgetReceipt(id)
    }
  }
  const endedTurns = new Map<string, CodexTurnEnd>()
  const unopenedTurns = new Set<string>()
  const openedTurns = new Set<string>()
  const turnKey = (threadId: string, turnId: string): string => JSON.stringify([threadId, turnId])
  const trimTurns = (turns: Set<string> | Map<string, CodexTurnEnd>): void => {
    for (const key of turns.keys()) {
      if (turns.size <= MAX_CODEX_RECORDED_TURN_ENDS) {
        break
      }
      turns.delete(key)
    }
  }
  const answeredTurn = (
    threadId: string,
    openTurnIds: ReadonlySet<string>,
    admits: (key: string) => boolean
  ): string | null => {
    const answered = [...armed.values()].flatMap(({ turn }) => {
      const key = turn?.threadId === threadId ? turnKey(threadId, turn.turnId) : null
      return turn && key && !openTurnIds.has(turn.turnId) && !endedTurns.has(key) && admits(key)
        ? [turn.turnId]
        : []
    })
    return answered.at(-1) ?? null
  }
  return {
    tick: () => ++clock,
    answered: (clientMessageId, at) =>
      reporting(() => {
        const entry = armed.get(clientMessageId)
        if (entry) {
          entry.answeredAt = at
          settleDoubt(clientMessageId)
        }
      }),
    observeStatus: (active) =>
      reporting(() => {
        status = { active, at: ++clock }
        if (active === false) {
          idleAt = status.at
          for (const id of armed.keys()) {
            settleDoubt(id)
          }
        }
      }),
    heldSends,
    arm(clientMessageId, requestedAt) {
      const existing = armed.get(clientMessageId)
      if (existing) {
        if (existing.requestedAt === null && requestedAt !== undefined) {
          existing.requestedAt = requestedAt
        }
        return true
      }
      if (!ensureDispatchEchoCapacity(armed, forgetReceipt)) {
        return false
      }
      return reporting(() => {
        armed.set(clientMessageId, { requestedAt: requestedAt ?? null, sequence: nextSequence++ })
        return true
      })
    },
    expect: receiptCorrelation.expect,
    receipt: receiptCorrelation.receipt,
    sentVia: receiptCorrelation.sentVia,
    echoedVia: receiptCorrelation.echoedVia,
    settle: (clientMessageId) =>
      reporting(() => {
        const removed = forgetReceipt(clientMessageId)
        settleReadyReceipts()
        return removed
      }),
    disarm: (clientMessageId) =>
      reporting(() => {
        forgetReceipt(clientMessageId)
        settleReadyReceipts()
      }),
    bindTurn: (clientMessageId, threadId, turnId, via, answeredAt) =>
      reporting(() => {
        const entry = armed.get(clientMessageId)
        if (!entry) {
          return null
        }
        entry.turn = { threadId, turnId, via }
        entry.answeredAt = answeredAt ?? ++clock
        settleReadyReceipts()
        const end = endedTurns.get(turnKey(threadId, turnId)) ?? null
        if (end) {
          entry.turnEnded = true
          settleDoubt(clientMessageId)
        }
        if (end && end.status !== 'completed') {
          armed.delete(clientMessageId)
        }
        return end
      }),
    answeredUnopenedTurn: (threadId, openTurnIds) =>
      answeredTurn(threadId, openTurnIds, (key) => !unopenedTurns.has(key)),
    answeredTurnLeftUnopened: (threadId, openTurnIds) =>
      answeredTurn(threadId, openTurnIds, (key) => unopenedTurns.has(key)),
    leftUnopened: (threadId, turnId) => trimTurns(unopenedTurns.add(turnKey(threadId, turnId))),
    opened: (threadId, turnId) => trimTurns(openedTurns.add(turnKey(threadId, turnId))),
    published: (threadId, turnId) =>
      reporting(() => trimTurns(publishedTurns.add(turnKey(threadId, turnId)))),
    hasOpened: (threadId, turnId) => openedTurns.has(turnKey(threadId, turnId)),
    endTurn: (threadId, turnId, end) =>
      reporting(() => {
        const turn = turnKey(threadId, turnId)
        endedTurns.delete(turn)
        trimTurns(endedTurns.set(turn, end))
        for (const [id, entry] of armed) {
          if (entry.turn?.threadId !== threadId || entry.turn.turnId !== turnId) {
            continue
          }
          entry.turnEnded = true
          settleDoubt(id)
          if (end.status !== 'completed') {
            armed.delete(id)
          }
        }
      }),
    requestOrigin: (clientMessageId) => {
      const origin = armed.get(clientMessageId)
      return origin?.requestedAt === null || origin === undefined
        ? null
        : { requestedAt: origin.requestedAt, sequence: origin.sequence }
    },
    repliedTurn: (clientMessageId, threadId, turnId) => {
      const entry = armed.get(clientMessageId)
      if (entry) {
        entry.openedTurn = { threadId, turnId }
      }
    },
    turnOpener: (threadId, turnId) => {
      // Sends are armed in sequence order, so the first match is the earliest.
      for (const [clientMessageId, { openedTurn, requestedAt, sequence }] of armed) {
        if (
          openedTurn?.threadId === threadId &&
          openedTurn.turnId === turnId &&
          requestedAt !== null
        ) {
          return { clientMessageId, requestOrigin: { requestedAt, sequence } }
        }
      }
      return null
    },
    latestSequence: () => nextSequence - 1,
    clear: () => {
      status = null
      idleAt = 0
      armed.clear()
      endedTurns.clear()
      receiptCorrelation.clear()
      unopenedTurns.clear()
      openedTurns.clear()
      publishedTurns.clear()
      nextSequence = 0
    },
    get size() {
      return armed.size
    }
  }
}
