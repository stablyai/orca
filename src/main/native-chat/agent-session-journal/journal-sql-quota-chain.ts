import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { commandTurnsByBody } from '../../../shared/agent-session/requests/structured-agent-session-command-entry'
import { isStructuredAgentSessionNonRequestRow } from '../../../shared/agent-session/requests/structured-agent-session-latest-request'
import { agentJournalSubmissionReturnedToCard } from '../../../shared/agent-session/requests/agent-session-queued-submission'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { agentSessionAccountHomePath } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import type { JournalStatusItem } from './journal-status-items'
import {
  usageLimitContinueTag,
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  CLEANUP_USAGE_LIMIT_MAX_SCAN_ROWS,
  type QuotaAccount,
  type QuotaLineage
} from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import {
  consumeJournalCutRow,
  readJournalSqlTurnUsageLimitBetween,
  scanJournalRequestBoundary,
  type JournalCutRowBudget
} from './journal-sql-usage-limit-lookup'

function account(
  state: JournalSqlStatusContext,
  id: string,
  reset?: number
): QuotaAccount | undefined {
  const launch = state.itemLaunchAccount(id)
  if (
    !launch ||
    launch.fence !== state.itemFence(id) ||
    (launch.route !== 'system' && !(launch.route === 'managed' && launch.accountId))
  ) {
    return
  }
  const home = agentSessionAccountHomePath(launch.accountHome)
  if (
    !home ||
    !('variable' in launch.accountHome) ||
    !['CODEX_HOME', 'CLAUDE_CONFIG_DIR'].includes(launch.accountHome.variable)
  ) {
    return
  }
  return {
    id: launch.route === 'system' ? null : launch.accountId!,
    home: normalizeRuntimePathForComparison(home),
    reset
  }
}

/** Follow only the automatic opener joins; unrelated requests end the chain. */
export function readUsageLimitChain(
  state: JournalSqlStatusContext,
  turnItemId: string,
  initialPosition: JournalStatusItem['position'],
  budget: JournalCutRowBudget = { remaining: CLEANUP_USAGE_LIMIT_MAX_SCAN_ROWS },
  reset?: number
): { bounded: boolean; chain: number; quota?: QuotaLineage } {
  let current = state.displayed(turnItemId)
  let currentPosition = initialPosition
  let chain = 0
  let inputBound = Infinity
  const commands = commandTurnsByBody((id) => state.displayed(id)?.body ?? null)
  const returned = (id: string) => {
    const send = state.inputForItem(id)
    return send !== undefined && agentJournalSubmissionReturnedToCard(send)
  }
  const launches = [account(state, turnItemId, reset)]
  const proven = new Set(launches.flatMap((l) => (l ? [l.id] : [])))
  while (current) {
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
    if (!input || !tag) {
      break
    }
    if (ordinal >= inputBound) {
      return { bounded: true, chain }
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
        (candidate.item.body.kind === 'message' &&
          candidate.item.body.role === 'user' &&
          returned(candidate.item.itemId))
    )
    if (prevScan.kind === 'bounded') {
      return { bounded: true, chain }
    }
    if (prevScan.kind !== 'found' || !readAgentJournalTurn(prevScan.candidate.item.body)) {
      return { bounded: true, chain }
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
      return { bounded: true, chain }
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
      return { bounded: true, chain }
    }
    const payer = account(state, previous.item.itemId, limit.resetsAt)
    launches.push(payer)
    if (payer) {
      proven.add(payer.id)
    }
    chain++
    if (chain > Math.max(0, proven.size - 1) + USAGE_LIMIT_CONTINUE_CHAIN_LIMIT) {
      return { bounded: true, chain }
    }
    current = previous.item
    currentPosition = previous.position
    inputBound = ordinal
  }
  if (!chain || !proven.size) {
    return { bounded: false, chain }
  }
  const byId = new Map<QuotaAccount['id'], QuotaAccount>()
  const byHome = new Map<string, QuotaAccount>()
  for (const launch of launches.toReversed()) {
    if (!launch) {
      return { bounded: true, chain }
    }
    const found = byId.get(launch.id) ?? byHome.get(launch.home)
    if (found) {
      if (found.id !== launch.id || found.home !== launch.home) {
        return { bounded: true, chain }
      }
      found.reset = launch.reset
    } else {
      byId.set(launch.id, launch)
      byHome.set(launch.home, launch)
    }
  }
  const visited = [...byId.values()]
  const retries = chain + 1 - visited.length
  return { bounded: retries > USAGE_LIMIT_CONTINUE_CHAIN_LIMIT, chain, quota: { visited, retries } }
}
