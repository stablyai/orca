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
  type UsageLimitOnwardFailureReason
} from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import type { JournalStatusItem } from './journal-status-items'
import {
  readJournalSqlTurnUsageLimitBetween,
  scanJournalRequestBoundary
} from './journal-sql-usage-limit-lookup'
import {
  latestRequestBoundary,
  readUsageLimitChain,
  usageLimitCutForBoundary,
  type LatestRequestBoundary
} from './journal-sql-status-cuts'

function onwardFailureKind(failure: unknown): UsageLimitOnwardFailureReason | null {
  const kind = readWholeAgentSessionFailureFact(failure)?.kind
  return kind === 'notSignedIn' || kind === 'modelUnavailable' ? kind : null
}

function turnOnwardFailure(
  state: JournalSqlStatusContext,
  turnItemId: string,
  floor: number
): UsageLimitOnwardFailureReason | null {
  const row = state.scope.db
    .prepare(
      `SELECT 1 AS hit FROM journal_items INDEXED BY journal_items_stop_turn
      WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status' AND turn_item_id=?
        AND signed_out=1 ${floor ? 'AND sequence>?' : ''} LIMIT 1`
    )
    .get(...state.scope.prefix, turnItemId, ...(floor ? [floor] : []))
  if (row) {
    state.scope.examined(row)
    return 'notSignedIn'
  }
  for (const { item } of state.select({ kind: 'scoped-statuses', turnItemId, floor })) {
    const displayed = state.displayed(item.itemId)
    if (
      displayed?.body.kind === 'status' &&
      readWholeAgentSessionFailureFact(displayed.body.failure)?.kind === 'modelUnavailable'
    ) {
      return 'modelUnavailable'
    }
  }
  return null
}

function signedOutOpener(
  state: JournalSqlStatusContext,
  candidate: JournalStatusItem,
  floor: number
) {
  const { item } = candidate
  let input: ReturnType<JournalSqlStatusContext['inputForItem']>
  let openerId: string
  let at: number | undefined
  let fence: number | undefined
  let kind: UsageLimitOnwardFailureReason | null = null
  if (item.body.kind === 'message' && item.body.role === 'user') {
    input = state.inputForItem(item.itemId)
    kind = input && input.dispatchState === 'rejected' ? onwardFailureKind(input.rejection) : null
    if (!input || !kind) {
      return null
    }
    openerId = item.itemId
    at = input.resolvedAt ?? input.submittedAt
    fence = input.fence
  } else {
    const turn = readAgentJournalTurn(item.body)
    if (
      !turn?.userItemId ||
      agentTurnVerdict({ state: turn.state, outcome: readAgentJournalTurnOutcome(turn) }) !==
        'failure'
    ) {
      return null
    }
    const alias = state.scope.db
      .prepare(
        'SELECT item_id FROM journal_item_aliases WHERE session_id=? AND epoch=? AND provider_item_id=?'
      )
      .get(...state.scope.prefix, turn.userItemId)
    input = state.inputForItem(
      alias ? String(state.scope.examined(alias).item_id) : turn.userItemId
    )
    if (!input || input.origin !== 'host') {
      return null
    }
    openerId = turn.userItemId
    at = item.recoveredAt ?? turn.completedAt ?? input.submittedAt
    fence = state.itemFence(item.itemId) ?? input.fence
  }
  const tag =
    input.origin === 'host'
      ? /^\d{13}-([0-9a-f]{16})[0-9a-f]{16}$/.exec(input.clientMessageId)?.[1]
      : undefined
  if (!tag || at === undefined) {
    return null
  }
  if (!kind) {
    kind = turnOnwardFailure(state, item.itemId, floor)
    if (!kind) {
      return null
    }
  }
  return {
    kind,
    tag,
    input,
    openerKeys: new Set([openerId, agentJournalSubmissionKey(input.clientMessageId)]),
    at,
    fence
  }
}

/** Sibling sweep-only read: sees through signed-out host continues to the original usage-limit cut. */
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
  const head = signedOutOpener(state, headItem, floor)
  if (!head) {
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
      const reset =
        limit.resetsAt ??
        (head.input.usageLimitContinuation?.resetFromSwitch === true &&
        head.input.usageLimitContinuation.turnItemId === prev.item.itemId
          ? head.input.usageLimitContinuation.resetsAt
          : undefined)
      if (
        reset === undefined ||
        usageLimitContinueTag({ turnItemId: prev.item.itemId, resetsAt: reset }) !== head.tag
      ) {
        return null
      }
      const fence = state.itemFence(prev.item.itemId)
      const failure = {
        at: head.at,
        ...(head.fence !== undefined ? { fence: head.fence } : {}),
        hops: hops + 1
      }
      return {
        turnItemId: prev.item.itemId,
        chain: readUsageLimitChain(state, prev.item.itemId, prev.position).chain,
        ...(fence === undefined ? {} : { fence }),
        ...(limit.resetsAt !== undefined ? { resetsAt: limit.resetsAt } : {}),
        turnEndedAt: prev.item.recoveredAt ?? prevTurn.completedAt,
        ...(head.kind === 'modelUnavailable'
          ? { modelUnavailable: failure }
          : { signedOut: failure })
      }
    }
    const prior = signedOutOpener(state, prev, floor)
    const sameSwitchCut =
      prior !== null &&
      head.input.usageLimitContinuation?.resetFromSwitch === true &&
      prior.input.usageLimitContinuation?.resetFromSwitch === true &&
      head.input.usageLimitContinuation.turnItemId ===
        prior.input.usageLimitContinuation.turnItemId &&
      usageLimitContinueTag({
        turnItemId: prior.input.usageLimitContinuation.turnItemId,
        resetsAt: prior.input.usageLimitContinuation.resetsAt
      }) === prior.tag
    if (!prior || (prior.tag !== head.tag && !sameSwitchCut)) {
      return null
    }
    beforePosition = prev.position
    openerKeys = prior.openerKeys
  }
  return null
}

export function readJournalSqlSweepCut(state: JournalSqlStatusContext): HostUsageLimitCut | null {
  const latest = latestRequestBoundary(state, 0)
  return (
    usageLimitCutForBoundary(state, latest, 0) ?? readJournalSqlSignedOutContinue(state, 0, latest)
  )
}
