import { agentTurnVerdict } from '../../../shared/agent-status/lifecycle/agent-turn-outcome'
import {
  readAgentSessionFailureFact,
  type AgentSessionFailureKind
} from '../../../shared/agent-session/failures/agent-session-failure'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { commandTurnsByBody } from '../../../shared/agent-session/requests/structured-agent-session-command-entry'
import { isStructuredAgentSessionNonRequestRow } from '../../../shared/agent-session/requests/structured-agent-session-latest-request'
import { usageLimitStopWithdrawal } from '../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  orcaStopCauseOfRow,
  type NativeChatOrcaStopCut
} from '../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import type { UsageLimitContinueIdentity } from '../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import { agentJournalSubmissionReturnedToCard } from '../../../shared/agent-session/requests/agent-session-queued-submission'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import type { JournalStatusItem } from './journal-status-items'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  usageLimitContinueTag,
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  type HostUsageLimitCut
} from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import {
  consumeJournalCutRow,
  hasPendingJournalSubmission,
  isJournalCutBudgetExhausted,
  readJournalSqlTurnUsageLimit,
  readJournalSqlTurnUsageLimitBetween,
  scanJournalRequestBoundary,
  type JournalCutRowBudget
} from './journal-sql-usage-limit-lookup'

export { readJournalSqlTurnUsageLimit } from './journal-sql-usage-limit-lookup'

/** A refused send its queued card took back is not a request; only user rows need the lookup. */
function returnedToCard(state: JournalSqlStatusContext, item: JournalStatusItem['item']): boolean {
  if (item.body.kind !== 'message' || item.body.role !== 'user') {
    return false
  }
  const send = state.inputForItem(item.itemId)
  return send !== undefined && agentJournalSubmissionReturnedToCard(send)
}

/** Merge only the two request-boundary families; command exclusions use current point lookups. */
export function latestRequestBoundary(
  state: JournalSqlStatusContext,
  floor: number,
  budget?: JournalCutRowBudget
):
  | { kind: 'user'; candidate: JournalStatusItem }
  | {
      kind: 'turn'
      item: JournalStatusItem['item']
      position: JournalStatusItem['position']
      lifecycle: NonNullable<ReturnType<typeof readAgentJournalTurn>>
      verdict: ReturnType<typeof agentTurnVerdict>
    }
  | { kind: 'none' }
  | { kind: 'bounded' } {
  if (isJournalCutBudgetExhausted(budget)) {
    return { kind: 'bounded' }
  }
  if (hasPendingJournalSubmission(state, floor)) {
    return { kind: 'none' }
  }
  const commands = commandTurnsByBody((id) => {
    const item = state.displayed(id)
    return item && (!floor || item.sequence > floor) ? item.body : null
  })
  const maxRows = budget?.remaining
  const hit = scanJournalRequestBoundary(
    state
      .select({ kind: 'turns', root: true, floor, ...(maxRows !== undefined ? { maxRows } : {}) })
      [Symbol.iterator](),
    state
      .select({ kind: 'users', floor, ...(maxRows !== undefined ? { maxRows } : {}) })
      [Symbol.iterator](),
    budget,
    ({ item }) =>
      isStructuredAgentSessionNonRequestRow(item, commands) ||
      returnedToCard(state, item) ||
      (!(item.body.kind === 'message' && item.body.role === 'user') &&
        !readAgentJournalTurn(item.body))
  )
  if (hit.kind !== 'found') {
    return hit
  }
  const { item, position } = hit.candidate
  if (item.body.kind === 'message' && item.body.role === 'user') {
    return { kind: 'user', candidate: hit.candidate }
  }
  const lifecycle = readAgentJournalTurn(item.body)!
  return {
    kind: 'turn',
    item,
    position,
    lifecycle,
    verdict: agentTurnVerdict({
      state: lifecycle.state,
      outcome: readAgentJournalTurnOutcome(lifecycle)
    })
  }
}

function latestCutTurn(
  state: JournalSqlStatusContext,
  floor: number,
  budget?: JournalCutRowBudget
) {
  const latest = latestRequestBoundary(state, floor, budget)
  return latest.kind === 'user'
    ? ({ kind: 'none' } as const)
    : latest.kind === 'turn'
      ? { ...latest, kind: 'found' as const }
      : latest
}

function usageLimitCutForTurn(
  state: JournalSqlStatusContext,
  latest: Extract<ReturnType<typeof latestCutTurn>, { kind: 'found' }>,
  floor: number,
  budget?: JournalCutRowBudget
): { bounded: boolean; cut: HostUsageLimitCut | null } {
  if (latest.verdict !== 'failure') {
    return { bounded: false, cut: null }
  }
  if (!consumeJournalCutRow(budget)) {
    return { bounded: true, cut: null }
  }
  const limit = readJournalSqlTurnUsageLimit(state, latest.item.itemId, floor)
  if (!limit) {
    return { bounded: false, cut: null }
  }
  const chainResult = readUsageLimitChain(state, latest.item.itemId, latest.position, budget)
  if (chainResult.bounded) {
    return { bounded: true, cut: null }
  }
  const fence = state.itemFence(latest.item.itemId)
  return {
    bounded: false,
    cut: {
      turnItemId: latest.item.itemId,
      chain: chainResult.chain,
      ...(fence === undefined ? {} : { fence }),
      ...(limit.resetsAt !== undefined ? { resetsAt: limit.resetsAt } : {}),
      turnEndedAt: latest.item.recoveredAt ?? latest.lifecycle.completedAt
    }
  }
}

export type LatestRequestBoundary = ReturnType<typeof latestRequestBoundary>

export function usageLimitCutForBoundary(
  state: JournalSqlStatusContext,
  latest: LatestRequestBoundary,
  floor = 0
): HostUsageLimitCut | null {
  return latest.kind === 'turn'
    ? usageLimitCutForTurn(state, { ...latest, kind: 'found' }, floor).cut
    : null
}

export function readJournalSqlUsageLimitCut(
  state: JournalSqlStatusContext,
  floor = 0
): HostUsageLimitCut | null {
  return usageLimitCutForBoundary(state, latestRequestBoundary(state, floor), floor)
}

/** Bounded variant for background cleanup: caps scanned rows across latest-turn and continuation-chain walks. */
export function readJournalSqlUsageLimitCutBounded(
  state: JournalSqlStatusContext,
  maxRows: number,
  floor = 0
): { bounded: boolean; cut: HostUsageLimitCut | null } {
  const budget: JournalCutRowBudget = { remaining: Math.max(0, Math.trunc(maxRows)) }
  const latest = latestCutTurn(state, floor, budget)
  return latest.kind === 'found'
    ? usageLimitCutForTurn(state, latest, floor, budget)
    : { bounded: latest.kind === 'bounded', cut: null }
}

/** Failure kinds that block further unattended agent mail until a person or reset continues the chat. */
export const MAIL_HOLDING_FAILURE_KINDS = [
  'usageLimitReached',
  'providerRejected',
  'notSignedIn',
  'modelUnavailable',
  'modelNotSelected',
  'contextFull'
] as const satisfies readonly AgentSessionFailureKind[]

const MAIL_HOLDING_FAILURE_KIND_SET: ReadonlySet<string> = new Set(MAIL_HOLDING_FAILURE_KINDS)
const MAIL_HOLDING_FAILURE_KIND_SQL = MAIL_HOLDING_FAILURE_KINDS.map((kind) => `'${kind}'`).join(
  ','
)

/** Category of a failure kind that holds unattended agent mail. */
export type QueueFailureMailHold = 'usageLimit' | 'permanent'

/** Whether a turn's own status rows report a failure kind that holds unattended agent mail. */
export function readJournalSqlTurnHoldsMail(
  state: JournalSqlStatusContext,
  turnItemId: string,
  floor = 0
): QueueFailureMailHold | null {
  const { scope } = state
  const row = scope.db
    .prepare(`SELECT item_id FROM journal_items INDEXED BY journal_items_stop_turn
    WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status' AND turn_item_id=?
      AND json_extract(payload_json,'$.body.failure.kind') IN (${MAIL_HOLDING_FAILURE_KIND_SQL})
      ${floor ? 'AND sequence>?' : ''}
    ORDER BY CASE WHEN json_extract(payload_json,'$.body.failure.kind')='usageLimitReached' THEN 0 ELSE 1 END,
      sequence,sequence_index,ordinal LIMIT 1`)
    .get(...scope.prefix, turnItemId, ...(floor ? [floor] : []))
  if (typeof row?.item_id !== 'string') {
    return null
  }
  scope.examined(row)
  const displayed = state.displayed(row.item_id)
  if (!displayed || !isRootAgentJournalItem(displayed) || displayed.body.kind !== 'status') {
    return null
  }
  const fact = readAgentSessionFailureFact(displayed.body.failure)
  if (!fact || !MAIL_HOLDING_FAILURE_KIND_SET.has(fact.kind)) {
    return null
  }
  return fact.kind === 'usageLimitReached' ? 'usageLimit' : 'permanent'
}

/** Follow only the automatic opener joins; unrelated requests end the chain. */
export function readUsageLimitChain(
  state: JournalSqlStatusContext,
  turnItemId: string,
  initialPosition: JournalStatusItem['position'],
  budget?: JournalCutRowBudget
): { bounded: boolean; chain: number } {
  let current = state.displayed(turnItemId)
  let currentPosition = initialPosition
  let chain = 0
  let inputBound = Infinity
  const commands = commandTurnsByBody((id) => state.displayed(id)?.body ?? null)
  while (current && chain < USAGE_LIMIT_CONTINUE_CHAIN_LIMIT) {
    const userItemId = readAgentJournalTurn(current.body)?.userItemId
    if (!userItemId) {
      break
    }
    const alias = state.scope.db
      .prepare(`SELECT item_id FROM journal_item_aliases
      WHERE session_id=? AND epoch=? AND provider_item_id=?`)
      .get(...state.scope.prefix, userItemId)
    const input = state.inputForItem(
      alias ? String(state.scope.examined(alias).item_id) : userItemId
    )
    const ordinal = input ? state.inputOrdinal(input.clientMessageId) : Infinity
    const tag =
      input?.origin === 'host'
        ? /^\d{13}-([0-9a-f]{16})[0-9a-f]{16}$/.exec(input.clientMessageId)?.[1]
        : undefined
    if (!input || !tag || ordinal >= inputBound) {
      break
    }
    const openerKeys = new Set([userItemId, agentJournalSubmissionKey(input.clientMessageId)])
    const maxRows = budget?.remaining
    const prevScan = scanJournalRequestBoundary(
      state
        .select({
          kind: 'turns',
          root: true,
          beforePosition: currentPosition,
          ...(maxRows !== undefined ? { maxRows } : {})
        })
        [Symbol.iterator](),
      state
        .select({
          kind: 'users',
          before: currentPosition,
          ...(maxRows !== undefined ? { maxRows } : {})
        })
        [Symbol.iterator](),
      budget,
      (candidate) =>
        openerKeys.has(candidate.item.itemId) ||
        isStructuredAgentSessionNonRequestRow(candidate.item, commands) ||
        returnedToCard(state, candidate.item)
    )
    if (prevScan.kind === 'bounded') {
      return { bounded: true, chain }
    }
    if (prevScan.kind !== 'found' || !readAgentJournalTurn(prevScan.candidate.item.body)) {
      break
    }
    const previous = prevScan.candidate
    if (!consumeJournalCutRow(budget)) {
      return { bounded: true, chain }
    }
    const limit = readJournalSqlTurnUsageLimitBetween(
      state,
      previous.item.itemId,
      previous.position,
      currentPosition
    )
    if (!limit) {
      break
    }
    const reset =
      limit.resetsAt ??
      (input.usageLimitContinuation?.resetFromSwitch === true &&
      input.usageLimitContinuation.turnItemId === previous.item.itemId
        ? input.usageLimitContinuation.resetsAt
        : undefined)
    if (
      reset === undefined ||
      usageLimitContinueTag({ turnItemId: previous.item.itemId, resetsAt: reset }) !== tag
    ) {
      break
    }
    chain++
    current = previous.item
    currentPosition = previous.position
    inputBound = ordinal
  }
  return { bounded: false, chain }
}

export function readJournalSqlUsageLimitStopWithdrawal(
  state: JournalSqlStatusContext
): UsageLimitContinueIdentity | undefined {
  return usageLimitStopWithdrawal(readJournalSqlUsageLimitCut(state))
}

export function readJournalSqlOrcaStopCut(
  state: JournalSqlStatusContext,
  floor = 0
): NativeChatOrcaStopCut | null {
  const latest = latestCutTurn(state, floor)
  if (latest.kind !== 'found' || latest.verdict !== 'interruption') {
    return null
  }
  for (const { item } of state.select({
    kind: 'scoped-statuses',
    turnItemId: latest.item.itemId,
    floor
  })) {
    const displayed = state.displayed(item.itemId)
    const cause = displayed && orcaStopCauseOfRow(displayed)
    if (cause) {
      return { turnItemId: latest.item.itemId, cause }
    }
  }
  return null
}
