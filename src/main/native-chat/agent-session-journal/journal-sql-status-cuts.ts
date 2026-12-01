import { agentTurnVerdict } from '../../../shared/agent-status/lifecycle/agent-turn-outcome'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { commandTurnsByBody } from '../../../shared/agent-session/requests/structured-agent-session-command-entry'
import { isStructuredAgentSessionNonRequestRow } from '../../../shared/agent-session/requests/structured-agent-session-latest-request'
import {
  nativeChatUsageLimitOfRow,
  usageLimitStopWithdrawal
} from '../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  orcaStopCauseOfRow,
  type NativeChatOrcaStopCut
} from '../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import type { UsageLimitContinueIdentity } from '../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import { agentJournalSubmissionReturnedToCard } from '../../../shared/agent-session/requests/agent-session-queued-submission'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import { compareJournalStatusPositions, type JournalStatusItem } from './journal-status-items'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  usageLimitContinueTag,
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  type HostUsageLimitCut
} from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'

/** A refused send its queued card took back is not a request; only user rows need the lookup. */
function returnedToCard(state: JournalSqlStatusContext, item: JournalStatusItem['item']): boolean {
  if (item.body.kind !== 'message' || item.body.role !== 'user') {
    return false
  }
  const send = state.inputForItem(item.itemId)
  return send !== undefined && agentJournalSubmissionReturnedToCard(send)
}

type RowBudget = { remaining: number }

const budgetExhausted = (budget?: RowBudget) => budget !== undefined && budget.remaining <= 0
const consumeRow = (budget?: RowBudget) =>
  !budget || (budget.remaining > 0 && ((budget.remaining -= 1), true))

function scanRequestBoundary(
  turns: Iterator<JournalStatusItem>,
  users: Iterator<JournalStatusItem>,
  budget: RowBudget | undefined,
  skip: (candidate: JournalStatusItem) => boolean
): { kind: 'found'; candidate: JournalStatusItem } | { kind: 'none' } | { kind: 'bounded' } {
  if (budgetExhausted(budget)) {
    return { kind: 'bounded' }
  }
  let turn = turns.next().value
  let user = users.next().value
  while (turn || user) {
    if (!consumeRow(budget)) {
      return { kind: 'bounded' }
    }
    const useTurn =
      turn && (!user || compareJournalStatusPositions(turn.position, user.position) >= 0)
    const candidate: JournalStatusItem = useTurn ? turn! : user!
    if (!skip(candidate)) {
      return { kind: 'found', candidate }
    }
    if (budgetExhausted(budget)) {
      return { kind: 'bounded' }
    }
    turn = useTurn ? turns.next().value : turn
    user = useTurn ? user : users.next().value
  }
  return { kind: 'none' }
}

/** Merge only the two request-boundary families; command exclusions use current point lookups. */
function latestCutTurn(
  state: JournalSqlStatusContext,
  floor: number,
  budget?: RowBudget
):
  | {
      kind: 'found'
      item: JournalStatusItem['item']
      position: JournalStatusItem['position']
      lifecycle: NonNullable<ReturnType<typeof readAgentJournalTurn>>
      verdict: ReturnType<typeof agentTurnVerdict>
    }
  | { kind: 'none' }
  | { kind: 'bounded' } {
  if (budgetExhausted(budget)) {
    return { kind: 'bounded' }
  }
  if (
    state
      .statusInputs()
      .some(
        (input) =>
          input.dispatchState === 'pending' && (!floor || (input.acceptedSequence ?? 0) > floor)
      )
  ) {
    return { kind: 'none' }
  }
  const commands = commandTurnsByBody((id) => {
    const item = state.displayed(id)
    return item && (!floor || item.sequence > floor) ? item.body : null
  })
  const hit = scanRequestBoundary(
    state.select({ kind: 'turns', root: true, floor })[Symbol.iterator](),
    state.select({ kind: 'users', floor })[Symbol.iterator](),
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
    return { kind: 'none' }
  }
  const lifecycle = readAgentJournalTurn(item.body)!
  return {
    kind: 'found',
    item,
    position,
    lifecycle,
    verdict: agentTurnVerdict({
      state: lifecycle.state,
      outcome: readAgentJournalTurnOutcome(lifecycle)
    })
  }
}

function usageLimitCutForTurn(
  state: JournalSqlStatusContext,
  latest: Extract<ReturnType<typeof latestCutTurn>, { kind: 'found' }>,
  floor: number,
  budget?: RowBudget
): { bounded: boolean; cut: HostUsageLimitCut | null } {
  const limit =
    latest.verdict === 'failure'
      ? readJournalSqlTurnUsageLimit(state, latest.item.itemId, floor)
      : null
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

export function readJournalSqlUsageLimitCut(
  state: JournalSqlStatusContext,
  floor = 0
): HostUsageLimitCut | null {
  const latest = latestCutTurn(state, floor)
  return latest.kind === 'found' ? usageLimitCutForTurn(state, latest, floor).cut : null
}

/** Bounded variant for background cleanup: caps scanned rows across latest-turn and continuation-chain walks. */
export function readJournalSqlUsageLimitCutBounded(
  state: JournalSqlStatusContext,
  maxRows: number,
  floor = 0
): { bounded: boolean; cut: HostUsageLimitCut | null } {
  const budget: RowBudget = { remaining: Math.max(0, Math.trunc(maxRows)) }
  const latest = latestCutTurn(state, floor, budget)
  return latest.kind === 'found'
    ? usageLimitCutForTurn(state, latest, floor, budget)
    : { bounded: latest.kind === 'bounded', cut: null }
}

/** The usage limit a turn's own status rows report, whatever else is pending in the chat. */
export function readJournalSqlTurnUsageLimit(
  state: JournalSqlStatusContext,
  turnItemId: string,
  floor = 0
): ReturnType<typeof nativeChatUsageLimitOfRow> | null {
  const { scope } = state
  const row = scope.db
    .prepare(`SELECT item_id FROM journal_items INDEXED BY journal_items_stop_turn
    WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status' AND turn_item_id=?
      AND json_extract(payload_json,'$.body.failure.kind')='usageLimitReached'
      ${floor ? 'AND sequence>?' : ''}
    ORDER BY sequence,sequence_index,ordinal LIMIT 1`)
    .get(...scope.prefix, turnItemId, ...(floor ? [floor] : []))
  if (typeof row?.item_id !== 'string') {
    return null
  }
  scope.examined(row)
  const displayed = state.displayed(row.item_id)
  return displayed && nativeChatUsageLimitOfRow(displayed)
}

/** Follow only the automatic opener joins; unrelated requests end the chain. */
function readUsageLimitChain(
  state: JournalSqlStatusContext,
  turnItemId: string,
  initialPosition: JournalStatusItem['position'],
  budget?: RowBudget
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
    const prevScan = scanRequestBoundary(
      state.select({ kind: 'turns', root: true, before: current.sequence + 1 })[Symbol.iterator](),
      state.select({ kind: 'users', before: currentPosition })[Symbol.iterator](),
      budget,
      (candidate) =>
        compareJournalStatusPositions(candidate.position, currentPosition) >= 0 ||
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
    if (budgetExhausted(budget)) {
      return { bounded: true, chain }
    }
    let limit: ReturnType<typeof nativeChatUsageLimitOfRow> = null
    for (const candidate of state.select({
      kind: 'scoped-statuses',
      turnItemId: previous.item.itemId
    })) {
      if (!consumeRow(budget)) {
        return { bounded: true, chain }
      }
      if (
        compareJournalStatusPositions(candidate.position, previous.position) > 0 &&
        compareJournalStatusPositions(candidate.position, currentPosition) < 0 &&
        (limit = nativeChatUsageLimitOfRow(candidate.item))
      ) {
        break
      }
    }
    if (
      limit?.resetsAt === undefined ||
      usageLimitContinueTag({ turnItemId: previous.item.itemId, resetsAt: limit.resetsAt }) !== tag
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
