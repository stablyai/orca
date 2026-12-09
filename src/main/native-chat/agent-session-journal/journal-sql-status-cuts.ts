import { agentTurnVerdict } from '../../../shared/agent-status/lifecycle/agent-turn-outcome'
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
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import type { JournalStatusItem } from './journal-status-items'
import {
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  type HostUsageLimitCut
} from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import {
  consumeJournalCutRow,
  hasPendingJournalSubmission,
  isJournalCutBudgetExhausted,
  readJournalSqlTurnUsageLimit,
  returnedToCard,
  scanJournalRequestBoundary,
  usageLimitChainStep,
  type JournalCutRowBudget
} from './journal-sql-usage-limit-lookup'

export { readJournalSqlTurnUsageLimit } from './journal-sql-usage-limit-lookup'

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
    const step = usageLimitChainStep(state, current, currentPosition, inputBound, commands, budget)
    if (step === 'bounded') {
      return { bounded: true, chain }
    }
    if (!step) {
      break
    }
    chain++
    current = step.previous.item
    currentPosition = step.previous.position
    inputBound = step.ordinal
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
