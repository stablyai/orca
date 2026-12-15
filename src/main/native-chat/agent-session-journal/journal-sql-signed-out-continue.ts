import { agentTurnVerdict } from '../../../shared/agent-status/lifecycle/agent-turn-outcome'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { commandTurnsByBody } from '../../../shared/agent-session/requests/structured-agent-session-command-entry'
import { isStructuredAgentSessionNonRequestRow } from '../../../shared/agent-session/requests/structured-agent-session-latest-request'
import { agentJournalSubmissionReturnedToCard } from '../../../shared/agent-session/requests/agent-session-queued-submission'
import { readWholeAgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  usageLimitContinueTag,
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  type HostUsageLimitCut,
  type HostUsageLimitOnwardCause
} from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import { compareJournalStatusPositions, type JournalStatusItem } from './journal-status-items'
import {
  readJournalSqlRootTurnPosition,
  readJournalSqlTurnPredictionDenied,
  readJournalSqlTurnSignedOut as turnSignedOut,
  readJournalSqlTurnUsageLimit,
  readJournalSqlTurnUsageLimitBetween,
  scanJournalRequestBoundary
} from './journal-sql-usage-limit-lookup'
import {
  latestRequestBoundary,
  readUsageLimitChain,
  usageLimitCutForBoundary,
  type LatestRequestBoundary
} from './journal-sql-status-cuts'

const isAgyTurn = (itemId: string): boolean => itemId.startsWith('legacy:antigravity:')
const isFailedTurn = (
  turn: ReturnType<typeof readAgentJournalTurn>
): turn is NonNullable<ReturnType<typeof readAgentJournalTurn>> =>
  Boolean(turn) &&
  agentTurnVerdict({ state: turn!.state, outcome: readAgentJournalTurnOutcome(turn!) }) ===
    'failure'

function classifyFailedTurnCause(
  state: JournalSqlStatusContext,
  turnItemId: string,
  floor: number
): { cause: HostUsageLimitOnwardCause; resetsAt?: number } | null {
  if (turnSignedOut(state, turnItemId, floor)) {
    return { cause: 'signed-out' }
  }
  const quota = isAgyTurn(turnItemId)
    ? readJournalSqlTurnUsageLimit(state, turnItemId, floor)
    : null
  return quota
    ? { cause: 'quota', resetsAt: quota.resetsAt }
    : isAgyTurn(turnItemId) && readJournalSqlTurnPredictionDenied(state, turnItemId, floor)
      ? { cause: 'prediction-denied' }
      : null
}

function buildFailedContinueHead(
  input: NonNullable<ReturnType<JournalSqlStatusContext['inputForItem']>>,
  openerId: string,
  at: number | undefined,
  fence: number | undefined,
  classified: { cause: HostUsageLimitOnwardCause; resetsAt?: number },
  turnItemId?: string
) {
  const tag =
    input.origin === 'host'
      ? /^\d{13}-([0-9a-f]{16})[0-9a-f]{16}$/.exec(input.clientMessageId)?.[1]
      : undefined
  return tag &&
    at !== undefined &&
    (classified.cause === 'signed-out' || input.usageLimitContinuation?.resetFromSwitch === true)
    ? {
        tag,
        input,
        openerKeys: new Set([openerId, agentJournalSubmissionKey(input.clientMessageId)]),
        at,
        fence,
        turnItemId,
        ...classified
      }
    : null
}

function failedContinueOpener(
  state: JournalSqlStatusContext,
  { item }: JournalStatusItem,
  floor: number
) {
  if (item.body.kind === 'message' && item.body.role === 'user') {
    const input = state.inputForItem(item.itemId)
    const fact =
      input?.dispatchState === 'rejected' ? readWholeAgentSessionFailureFact(input.rejection) : null
    const classified: { cause: HostUsageLimitOnwardCause } | null =
      fact?.kind === 'notSignedIn'
        ? { cause: 'signed-out' }
        : fact?.kind === 'providerRejected' &&
            fact.predictionPermissionDenied &&
            fact.neverReachedAgent !== true
          ? { cause: 'prediction-denied' }
          : null
    return input && classified
      ? buildFailedContinueHead(
          input,
          item.itemId,
          input.resolvedAt ?? input.submittedAt,
          input.fence,
          classified
        )
      : null
  }
  const turn = readAgentJournalTurn(item.body)
  const classified =
    isFailedTurn(turn) && turn.userItemId
      ? classifyFailedTurnCause(state, item.itemId, floor)
      : null
  if (!turn?.userItemId || !classified) {
    return null
  }
  const alias = state.scope.db
    .prepare(
      'SELECT item_id FROM journal_item_aliases WHERE session_id=? AND epoch=? AND provider_item_id=?'
    )
    .get(...state.scope.prefix, turn.userItemId)
  const input = state.inputForItem(
    alias ? String(state.scope.examined(alias).item_id) : turn.userItemId
  )
  return input
    ? buildFailedContinueHead(
        input,
        turn.userItemId,
        item.recoveredAt ?? turn.completedAt ?? input.submittedAt,
        state.itemFence(item.itemId) ?? input.fence,
        classified,
        item.itemId
      )
    : null
}

function resolveSwitchedContinueRoot(
  state: JournalSqlStatusContext,
  head: NonNullable<ReturnType<typeof failedContinueOpener>>,
  headPosition: JournalStatusItem['position'],
  floor: number
): HostUsageLimitCut | null {
  const ptr = head.input.usageLimitContinuation
  if (
    ptr?.resetFromSwitch !== true ||
    usageLimitContinueTag({ turnItemId: ptr.turnItemId, resetsAt: ptr.resetsAt }) !== head.tag ||
    (head.cause === 'quota' && !isAgyTurn(ptr.turnItemId))
  ) {
    return null
  }
  const rootPos = readJournalSqlRootTurnPosition(state, ptr.turnItemId)
  if (!rootPos) {
    return null
  }
  const rootItem =
    compareJournalStatusPositions(rootPos, headPosition) < 0 && (!floor || rootPos.sequence > floor)
      ? state.displayed(ptr.turnItemId)
      : null
  const rootTurn = rootItem && readAgentJournalTurn(rootItem.body)
  if (!rootItem || !isFailedTurn(rootTurn)) {
    return null
  }
  const fence = state.itemFence(ptr.turnItemId)
  const base = {
    turnItemId: ptr.turnItemId,
    ...(fence !== undefined && { fence }),
    turnEndedAt: rootItem.recoveredAt ?? rootTurn.completedAt,
    signedOut: {
      at: head.at,
      ...(head.fence !== undefined && { fence: head.fence }),
      ...(head.cause !== 'signed-out' && {
        cause: head.cause,
        ...(head.turnItemId !== undefined && { turnItemId: head.turnItemId })
      }),
      ...(head.resetsAt !== undefined && { resetsAt: head.resetsAt })
    }
  }
  const origLimit = readJournalSqlTurnUsageLimit(state, ptr.turnItemId, floor)
  if (origLimit) {
    return origLimit.resetsAt === undefined || origLimit.resetsAt === ptr.resetsAt
      ? {
          ...base,
          chain: readUsageLimitChain(state, ptr.turnItemId, rootPos).chain,
          ...(origLimit.resetsAt !== undefined && { resetsAt: origLimit.resetsAt })
        }
      : null
  }
  return isAgyTurn(ptr.turnItemId) &&
    readJournalSqlTurnPredictionDenied(state, ptr.turnItemId, floor)
    ? { ...base, chain: 0, switchOnly: true }
    : null
}

/** Sibling sweep-only read: direct prediction-denied roots and failed host continues back to the original cut. */
export function readJournalSqlSignedOutContinue(
  state: JournalSqlStatusContext,
  floor = 0,
  latest?: LatestRequestBoundary
): HostUsageLimitCut | null {
  const boundary = latest ?? latestRequestBoundary(state, floor)
  if (boundary.kind !== 'user' && (boundary.kind !== 'turn' || boundary.verdict !== 'failure')) {
    return null
  }
  const headItem: JournalStatusItem =
    boundary.kind === 'user'
      ? boundary.candidate
      : { item: boundary.item, position: boundary.position }
  const head = failedContinueOpener(state, headItem, floor)
  if (!head) {
    if (
      boundary.kind !== 'turn' ||
      !isAgyTurn(boundary.item.itemId) ||
      turnSignedOut(state, boundary.item.itemId, floor) ||
      readJournalSqlTurnUsageLimit(state, boundary.item.itemId, floor) ||
      !readJournalSqlTurnPredictionDenied(state, boundary.item.itemId, floor)
    ) {
      return null
    }
    const fence = state.itemFence(boundary.item.itemId)
    return {
      turnItemId: boundary.item.itemId,
      chain: 0,
      switchOnly: true,
      ...(fence === undefined ? {} : { fence }),
      turnEndedAt: boundary.item.recoveredAt ?? boundary.lifecycle.completedAt
    }
  }
  if (head.input.usageLimitContinuation?.resetFromSwitch === true) {
    return resolveSwitchedContinueRoot(state, head, headItem.position, floor)
  }
  if (head.cause !== 'signed-out') {
    return null
  }
  const commands = commandTurnsByBody((id) => {
    const item = state.displayed(id)
    return item && (!floor || item.sequence > floor) ? item.body : null
  })
  let beforePosition = headItem.position
  let openerKeys = head.openerKeys
  for (let hops = 0; hops < USAGE_LIMIT_CONTINUE_CHAIN_LIMIT; hops++) {
    const scan = scanJournalRequestBoundary(
      state.select({ kind: 'turns', root: true, floor, beforePosition })[Symbol.iterator](),
      state.select({ kind: 'users', floor, before: beforePosition })[Symbol.iterator](),
      undefined,
      ({ item }) => {
        if (openerKeys.has(item.itemId) || isStructuredAgentSessionNonRequestRow(item, commands)) {
          return true
        }
        if (item.body.kind !== 'message' || item.body.role !== 'user') {
          return false
        }
        const send = state.inputForItem(item.itemId)
        return send !== undefined && agentJournalSubmissionReturnedToCard(send)
      }
    )
    if (scan.kind !== 'found') {
      return null
    }
    const prev = scan.candidate
    const prevTurn = readAgentJournalTurn(prev.item.body)
    const limit = prevTurn
      ? readJournalSqlTurnUsageLimitBetween(state, prev.item.itemId, prev.position, beforePosition)
      : null
    if (prevTurn && limit) {
      if (
        limit.resetsAt === undefined ||
        usageLimitContinueTag({ turnItemId: prev.item.itemId, resetsAt: limit.resetsAt }) !==
          head.tag
      ) {
        return null
      }
      const fence = state.itemFence(prev.item.itemId)
      return {
        turnItemId: prev.item.itemId,
        chain: readUsageLimitChain(state, prev.item.itemId, prev.position).chain,
        ...(fence === undefined ? {} : { fence }),
        resetsAt: limit.resetsAt,
        turnEndedAt: prev.item.recoveredAt ?? prevTurn.completedAt,
        signedOut: { at: head.at, ...(head.fence !== undefined ? { fence: head.fence } : {}) }
      }
    }
    const prior = failedContinueOpener(state, prev, floor)
    if (!prior || prior.cause !== 'signed-out' || prior.tag !== head.tag) {
      return null
    }
    ;[beforePosition, openerKeys] = [prev.position, prior.openerKeys]
  }
  return null
}

export function readJournalSqlSweepCut(state: JournalSqlStatusContext): HostUsageLimitCut | null {
  const latest = latestRequestBoundary(state, 0)
  return (
    readJournalSqlSignedOutContinue(state, 0, latest) ?? usageLimitCutForBoundary(state, latest, 0)
  )
}
