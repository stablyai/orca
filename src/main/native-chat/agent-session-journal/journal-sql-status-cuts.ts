import { effectiveCutCooldownResetAt } from '#shared/agent-accounts/account-cooldown-codec'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { isNativeChatUsageLimitContinue } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { agentTurnVerdict } from '../../../shared/agent-status/lifecycle/agent-turn-outcome'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { commandTurnsByBody } from '../../../shared/agent-session/requests/structured-agent-session-command-entry'
import {
  orcaStopCauseOfRow,
  type NativeChatOrcaStopCut
} from '../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import { journalSqlReportCheck } from './status/journal-sql-wake-turn'
import { isJournalSqlSkippedRequestRow } from './request-failures/journal-request-boundary-row'
import { journalDomainSendingInputs } from './input-order/journal-domain-input-populations'
import type { JournalSqlStatusContext } from './status/journal-sql-status-context'
import type { AgentSessionUsageLimit } from '../../../shared/agent-session/failures/agent-session-usage-limit'
import type { JournalStatusItem } from './status/journal-status-items'
import { isQueuedAgentJournalSubmission } from '#shared/agent-session/requests/agent-session-queued-submission'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  hostUsageLimitContinueTag,
  unsentContinueTag,
  usageLimitContinueTag,
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  usageLimitAccountKey,
  type HostUsageLimitCut,
  type UsageLimitBlock
} from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import {
  consumeJournalCutRow,
  hasPendingJournalSubmission,
  isJournalCutBudgetExhausted,
  readJournalSqlTurnUsageLimit,
  readJournalSqlTurnUsageLimitBetween,
  scanJournalRequestBoundary,
  type JournalCutRowBudget
} from './status/journal-sql-usage-limit-lookup'

export { readJournalSqlTurnUsageLimit } from './status/journal-sql-usage-limit-lookup'

/** Merge only the two request-boundary families; command exclusions use current point lookups.
 *  `switchingFrom`, the chat's agent, looks past sends that wait for the chat to switch to another. */
export function latestRequestBoundary(
  state: JournalSqlStatusContext,
  floor: number,
  budget?: JournalCutRowBudget,
  switchingFrom?: string,
  includeReports = false
):
  | { kind: 'user'; candidate: JournalStatusItem }
  | {
      kind: 'turn'
      retryUnsent?: true
      refusedContinue?: AgentJournalSubmission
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
  let switching: Set<string> | undefined
  if (switchingFrom === undefined) {
    if (hasPendingJournalSubmission(state, floor)) {
      return { kind: 'none' }
    }
  } else {
    for (const send of journalDomainSendingInputs(state.scope)) {
      if (
        !isQueuedAgentJournalSubmission(send) ||
        send.targetSelection === undefined ||
        send.targetSelection.agent === switchingFrom
      ) {
        return { kind: 'none' }
      }
      switching ??= new Set()
      switching.add(agentJournalSubmissionKey(send.clientMessageId))
    }
  }
  const commands = commandTurnsByBody((id) => {
    const item = state.displayed(id)
    return item && (!floor || item.sequence > floor) ? item.body : null
  })
  const maxRows = budget?.remaining
  // Only one refused host Continue may separate the latest request from its limit.
  let retry: AgentJournalSubmission | undefined
  const skipUnsent = (send: AgentJournalSubmission) => {
    if (retry || !unsentContinueTag(send)) {
      return false
    }
    retry = send
    return true
  }
  let refusedContinue: AgentJournalSubmission | null | undefined
  const skipReports = includeReports
    ? () => false
    : journalSqlReportCheck(state.scope, floor, switching, budget)
  const hit = scanJournalRequestBoundary(
    state
      .select({ kind: 'turns', root: true, floor, ...(maxRows !== undefined ? { maxRows } : {}) })
      [Symbol.iterator](),
    state
      .select({ kind: 'users', floor, ...(maxRows !== undefined ? { maxRows } : {}) })
      [Symbol.iterator](),
    budget,
    ({ item }) =>
      switching?.has(item.itemId) ||
      isJournalSqlSkippedRequestRow(state, item, commands, skipUnsent, skipReports, (send) => {
        if (send === retry || refusedContinue === undefined) {
          refusedContinue = isNativeChatUsageLimitContinue(item.body, true) ? send : null
        }
      }) ||
      (!(item.body.kind === 'message' && item.body.role === 'user') &&
        !readAgentJournalTurn(item.body))
  )
  if (hit.kind !== 'found') {
    return hit
  }
  const { item, position } = hit.candidate
  if (item.body.kind === 'message' && item.body.role === 'user') {
    return retry ? { kind: 'none' } : { kind: 'user', candidate: hit.candidate }
  }
  const lifecycle = readAgentJournalTurn(item.body)!
  if (retry) {
    if (!consumeJournalCutRow(budget)) {
      return { kind: 'bounded' }
    }
    const limit = readJournalSqlTurnUsageLimit(state, item.itemId, floor)
    const matched = Boolean(limit && matchesLimit(retry, item.itemId, limit))
    const opener = !matched ? inputForUserItem(state, lifecycle.userItemId) : undefined
    const sameWalk =
      opener?.origin === 'host' &&
      ((retry.usageLimitContinuation?.resetFromSwitch === true &&
        opener.usageLimitContinuation?.resetFromSwitch === true &&
        opener.usageLimitContinuation.turnItemId === retry.usageLimitContinuation.turnItemId) ||
        (hostUsageLimitContinueTag(opener) !== undefined &&
          hostUsageLimitContinueTag(opener) === hostUsageLimitContinueTag(retry)))
    if (!matched && !sameWalk) {
      return { kind: 'none' }
    }
  }
  return {
    kind: 'turn',
    item,
    position,
    lifecycle,
    ...(retry && { retryUnsent: true }),
    ...(refusedContinue && { refusedContinue }),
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

function inputForUserItem(state: JournalSqlStatusContext, userItemId: string | undefined) {
  if (!userItemId) {
    return undefined
  }
  const alias = state.scope.db
    .prepare(`SELECT item_id FROM journal_item_aliases
    WHERE session_id=? AND epoch=? AND provider_item_id=?`)
    .get(...state.scope.prefix, userItemId)
  return state.inputForItem(alias ? String(state.scope.examined(alias).item_id) : userItemId)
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
  const chainResult = readUsageLimitChain(state, latest.item.itemId, latest.position, { budget })
  const block = chainResult
    ? readUsageLimitBlock(state, latest.item, latest.position, floor, budget, chainResult.chain)
    : null
  if (!chainResult || block === null) {
    return { bounded: true, cut: null }
  }
  const retry = latest.refusedContinue
  const turnItemId = latest.item.itemId
  const fence = state.itemFence(turnItemId)
  const launchAccount = state.itemLaunchAccount(latest.item.itemId)
  const { startedAt, userItemId } = latest.lifecycle
  const model = inputForUserItem(state, userItemId)?.options?.model
  return {
    bounded: false,
    cut: {
      turnItemId,
      ...(latest.retryUnsent && { retryUnsent: true }),
      ...(retry && matchesLimit(retry, turnItemId, limit) && { retryStoppedCommands: true }),
      ...chainResult,
      ...(block && { block }),
      ...(fence === undefined ? {} : { fence }),
      ...(model !== undefined ? { model } : {}),
      ...(startedAt === undefined ? {} : { turnStartedAt: startedAt }),
      ...(launchAccount ? { launchAccount } : {}),
      ...limit,
      turnEndedAt: latest.lifecycle.completedAt ?? latest.item.recoveredAt
    }
  }
}

type LatestRequestBoundary = ReturnType<typeof latestRequestBoundary>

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
  floor = 0,
  switchingFrom?: string
): HostUsageLimitCut | null {
  const latest = latestRequestBoundary(state, floor, undefined, switchingFrom)
  return usageLimitCutForBoundary(state, latest, floor)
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

function matchesLimit(
  input: AgentJournalSubmission,
  turnItemId: string,
  limit: AgentSessionUsageLimit,
  tag = hostUsageLimitContinueTag(input)
): boolean {
  const ptr = input.usageLimitContinuation
  const resetsAt =
    limit.resetsAt ??
    (ptr?.resetFromSwitch && ptr.turnItemId === turnItemId ? ptr.resetsAt : undefined)
  return resetsAt !== undefined && tag === usageLimitContinueTag({ turnItemId, resetsAt })
}

const BLOCK_SCAN_LIMIT = 14

/** Derive this account's unbroken usage-limit block across Continues, released mail, person retries and legacy rows. */
export function readUsageLimitBlock(
  state: JournalSqlStatusContext,
  item: JournalStatusItem['item'],
  pos: JournalStatusItem['position'],
  floor = 0,
  budget?: JournalCutRowBudget,
  chain = 0
): UsageLimitBlock | undefined | null {
  const root = readAgentJournalTurn(item.body)
  const ended = root?.completedAt ?? item.recoveredAt
  if (ended === undefined || isJournalCutBudgetExhausted(budget)) {
    return ended === undefined ? undefined : null
  }
  const target = usageLimitAccountKey(state.itemLaunchAccount(item.itemId))
  const isAuto = (uid?: string) => inputForUserItem(state, uid)?.origin === 'host'
  const cmds = commandTurnsByBody((id) => {
    const row = state.displayed(id)
    return row && (!floor || row.sequence > floor) ? row.body : null
  })
  let [startedAt, earlyTries, auto, upper, n] = [ended, 0, isAuto(root?.userItemId), pos, 0]
  let seen = 0
  const cap = budget ? Math.min(BLOCK_SCAN_LIMIT, budget.remaining) : BLOCK_SCAN_LIMIT
  const prevs = state.select({
    kind: 'turns',
    root: true,
    floor,
    beforePosition: pos,
    maxRows: cap + 1
  })
  for (const prev of prevs) {
    if (!consumeJournalCutRow(budget)) {
      return null
    }
    if (++seen > BLOCK_SCAN_LIMIT) {
      return n > 0
        ? { startedAt: 0, earlyTries: Math.max(earlyTries, 2) }
        : chain > 0
          ? { startedAt: ended, earlyTries: 0 }
          : undefined
    }
    if (cmds.has(prev.item.itemId)) {
      continue
    }
    const acct = usageLimitAccountKey(state.itemLaunchAccount(prev.item.itemId))
    if (target !== undefined && acct !== undefined && acct !== target) {
      continue
    }
    const t = readAgentJournalTurn(prev.item.body)
    const v = t && agentTurnVerdict({ state: t.state, outcome: readAgentJournalTurnOutcome(t) })
    if (!t || (v === 'success' && acct === target)) {
      break
    }
    if (v !== 'failure') {
      continue
    }
    if (!consumeJournalCutRow(budget)) {
      return null
    }
    const lim = readJournalSqlTurnUsageLimitBetween(state, prev.item.itemId, prev.position, upper)
    upper = prev.position
    const at = t.completedAt ?? prev.item.recoveredAt
    if (!lim || at === undefined) {
      continue
    }
    if (effectiveCutCooldownResetAt({ ...lim, turnEndedAt: at }, ended) <= ended) {
      break
    }
    ;[earlyTries, startedAt, auto] = [
      earlyTries + Number(auto),
      Math.min(startedAt, at),
      isAuto(t.userItemId)
    ]
    n++
  }
  return n > 0 || chain > 0 ? { startedAt, earlyTries } : undefined
}

/** Follow only the automatic opener joins; unrelated requests end the chain. */
export function readUsageLimitChain(
  state: JournalSqlStatusContext,
  turnItemId: string,
  initialPosition: JournalStatusItem['position'],
  { budget }: { budget?: JournalCutRowBudget } = {},
  acceptPredecessor?: (
    current: string,
    previous: JournalStatusItem,
    limit: AgentSessionUsageLimit
  ) => boolean
): Pick<HostUsageLimitCut, 'chain' | 'refused'> | null {
  const refused: NonNullable<HostUsageLimitCut['refused']> = []
  const note = (
    item: JournalStatusItem['item'],
    limit: AgentSessionUsageLimit & { codexModelLimit?: true }
  ) => {
    const launch = state.itemLaunchAccount(item.itemId)
    const id = launch?.route === 'system' ? null : launch?.accountId
    const end = readAgentJournalTurn(item.body)?.completedAt ?? item.recoveredAt
    if (id !== undefined && end) {
      refused.push({ ...limit, id, turnEndedAt: end })
    }
  }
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
    const input = inputForUserItem(state, userItemId)
    const ordinal = input ? state.inputOrdinal(input.clientMessageId) : Infinity
    const tag = hostUsageLimitContinueTag(input)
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
        isJournalSqlSkippedRequestRow(
          state,
          candidate.item,
          commands,
          (send) => unsentContinueTag(send) === tag
        )
    )
    if (prevScan.kind === 'bounded') {
      return null
    }
    if (prevScan.kind !== 'found' || !readAgentJournalTurn(prevScan.candidate.item.body)) {
      break
    }
    const previous = prevScan.candidate
    if (!consumeJournalCutRow(budget)) {
      return null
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
    if (!matchesLimit(input, previous.item.itemId, limit, tag)) {
      break
    }
    if (acceptPredecessor && !acceptPredecessor(current.itemId, previous, limit)) {
      break
    }
    if (!acceptPredecessor) {
      note(previous.item, limit)
    }
    chain++
    current = previous.item
    currentPosition = previous.position
    inputBound = ordinal
  }
  return { chain, ...(refused.length && { refused }) }
}

export function readJournalSqlOrcaStopCut(
  state: JournalSqlStatusContext,
  floor = 0
): NativeChatOrcaStopCut | null {
  const latest = latestRequestBoundary(state, floor, undefined, undefined, true)
  if (latest.kind !== 'turn' || latest.verdict !== 'interruption') {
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
