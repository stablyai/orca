import { usageLimitStopWithdrawal } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { UsageLimitContinueIdentity } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import { agentTurnVerdict } from '../../../../shared/agent-status/lifecycle/agent-turn-outcome'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { commandTurnsByBody } from '../../../../shared/agent-session/requests/structured-agent-session-command-entry'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  hostContinueRejectionCause,
  unsentContinueTag,
  usageLimitContinueTag,
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  type HostUsageLimitCut,
  type HostUsageLimitOnwardCause
} from '../../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { JournalSqlStatusContext } from '../status/journal-sql-status-context'
import {
  compareJournalStatusPositions,
  type JournalStatusItem
} from '../status/journal-status-items'
import {
  readJournalSqlRootTurnPosition,
  readJournalSqlTurnPredictionDenied,
  readJournalSqlTurnUsageLimit,
  readJournalSqlTurnUsageLimitBetween,
  scanJournalRequestBoundary
} from '../status/journal-sql-usage-limit-lookup'
import { isJournalSqlSkippedRequestRow } from '../request-failures/journal-request-boundary-row'
import {
  latestRequestBoundary,
  readUsageLimitChain,
  usageLimitCutForBoundary
} from '../journal-sql-status-cuts'

const isAgyTurn = (itemId: string): boolean => itemId.startsWith('legacy:antigravity:')
const isFailedTurn = (
  turn: ReturnType<typeof readAgentJournalTurn>
): turn is NonNullable<ReturnType<typeof readAgentJournalTurn>> =>
  Boolean(turn) &&
  agentTurnVerdict({ state: turn!.state, outcome: readAgentJournalTurnOutcome(turn!) }) ===
    'failure'

type Failure = { cause: HostUsageLimitOnwardCause; resetsAt?: number; noSubscription?: boolean }

function turnSignedOut(
  state: JournalSqlStatusContext,
  turnItemId: string,
  floor: number
): Failure | undefined {
  const row = state.scope.db
    .prepare(
      `SELECT json_extract(payload_json,'$.body.failure.noSubscription') AS no_subscription
      FROM journal_items INDEXED BY journal_items_signed_out
      WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status' AND turn_item_id=?
        AND signed_out=1 ${floor ? 'AND sequence>?' : ''} LIMIT 1`
    )
    .get(...state.scope.prefix, turnItemId, ...(floor ? [floor] : []))
  if (!row) {
    return undefined
  }
  state.scope.examined(row)
  return { cause: 'signed-out', noSubscription: Boolean(row.no_subscription) }
}

function noSubscriptionStop(
  state: JournalSqlStatusContext,
  head: Failure,
  limitedTurnItemId: string
): Pick<NonNullable<HostUsageLimitCut['signedOut']>, 'noSubscription'> {
  const accountId = head.noSubscription && state.itemLaunchAccount(limitedTurnItemId)?.accountId
  return head.noSubscription
    ? { noSubscription: accountId ? { limitedAccountId: accountId } : {} }
    : {}
}

function failedContinueOpener(
  state: JournalSqlStatusContext,
  candidate: JournalStatusItem,
  floor: number,
  classified?: Failure
) {
  const { item } = candidate
  let input: ReturnType<JournalSqlStatusContext['inputForItem']>
  let openerId: string
  let at: number | undefined
  let fence: number | undefined
  if (item.body.kind === 'message' && item.body.role === 'user') {
    input = state.inputForItem(item.itemId)
    const cause = input && hostContinueRejectionCause(input)
    if (!input || !cause) {
      return null
    }
    classified = { cause }
    openerId = item.itemId
    at = input.resolvedAt ?? input.submittedAt
    fence = input.fence
  } else {
    const turn = readAgentJournalTurn(item.body)
    if (!turn?.userItemId || !isFailedTurn(turn)) {
      return null
    }
    classified ??= turnSignedOut(state, item.itemId, floor)
    if (!classified) {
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
    if (!input) {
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
  return tag &&
    at !== undefined &&
    (classified.cause === 'signed-out' || input.usageLimitContinuation?.resetFromSwitch === true)
    ? {
        tag,
        input,
        openerKeys: new Set([openerId, agentJournalSubmissionKey(input.clientMessageId)]),
        at,
        fence,
        turnItemId: item.body.kind === 'turn' ? item.itemId : undefined,
        ...classified
      }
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
    ((head.cause === 'quota' || head.cause === 'model-unavailable') && !isAgyTurn(ptr.turnItemId))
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
  let afterModelRefusal: true | undefined
  if (head.cause === 'quota') {
    for (const row of state.select({ kind: 'users', after: rootPos, before: headPosition })) {
      const previous = failedContinueOpener(state, row, floor)
      if (previous?.cause === 'model-unavailable' && previous.tag === head.tag) {
        afterModelRefusal = true
        break
      }
    }
  }
  const base = {
    ...(afterModelRefusal && { afterModelRefusal }),
    ...((head.cause === 'model-unavailable' || afterModelRefusal) && {
      launchAccount: state.itemLaunchAccount(ptr.turnItemId)
    }),
    ...(head.cause === 'model-unavailable' && {
      modelRefused: { at: head.at, fence: head.fence, model: head.input.options?.model }
    }),
    turnItemId: ptr.turnItemId,
    ...(fence !== undefined && { fence }),
    turnEndedAt: rootItem.recoveredAt ?? rootTurn.completedAt,
    signedOut:
      head.cause === 'model-unavailable'
        ? undefined
        : {
            at: head.at,
            ...(head.fence !== undefined && { fence: head.fence }),
            ...(head.cause !== 'signed-out' && {
              cause: head.cause
            }),
            ...(head.turnItemId !== undefined && { turnItemId: head.turnItemId }),
            ...noSubscriptionStop(state, head, ptr.turnItemId),
            ...(head.resetsAt !== undefined && { resetsAt: head.resetsAt })
          }
  }
  const origLimit = readJournalSqlTurnUsageLimit(state, ptr.turnItemId, floor)
  if (origLimit) {
    return origLimit.resetsAt === undefined || origLimit.resetsAt === ptr.resetsAt
      ? {
          ...base,
          chain: readUsageLimitChain(state, ptr.turnItemId, rootPos)!.chain,
          turnEndedAt: rootTurn.completedAt ?? rootItem.recoveredAt,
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
  boundary = latestRequestBoundary(state, floor),
  quota = usageLimitCutForBoundary(state, boundary, floor)
): HostUsageLimitCut | null {
  if (boundary.kind !== 'user' && (boundary.kind !== 'turn' || boundary.verdict !== 'failure')) {
    return null
  }
  const headItem: JournalStatusItem =
    boundary.kind === 'user'
      ? boundary.candidate
      : { item: boundary.item, position: boundary.position }
  const id = headItem.item.itemId
  if (quota && !isAgyTurn(id)) {
    return null
  }
  const failure: Failure | undefined =
    boundary.kind === 'user'
      ? undefined
      : quota
        ? { cause: 'quota', resetsAt: quota.resetsAt }
        : (turnSignedOut(state, id, floor) ??
          (isAgyTurn(id) && readJournalSqlTurnPredictionDenied(state, id, floor)
            ? { cause: 'prediction-denied' }
            : undefined))
  if (boundary.kind === 'turn' && !failure) {
    return null
  }
  const head = failedContinueOpener(state, headItem, floor, failure)
  if (!head) {
    if (boundary.kind !== 'turn' || failure?.cause !== 'prediction-denied') {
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
      ({ item }) =>
        openerKeys.has(item.itemId) ||
        isJournalSqlSkippedRequestRow(
          state,
          item,
          commands,
          (send) => unsentContinueTag(send) === head.tag
        )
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
        chain: readUsageLimitChain(state, prev.item.itemId, prev.position)!.chain,
        ...(fence === undefined ? {} : { fence }),
        resetsAt: limit.resetsAt,
        turnEndedAt: prevTurn.completedAt ?? prev.item.recoveredAt,
        signedOut: {
          at: head.at,
          ...(head.fence !== undefined ? { fence: head.fence } : {}),
          ...(head.turnItemId !== undefined && { turnItemId: head.turnItemId }),
          ...noSubscriptionStop(state, head, prev.item.itemId)
        }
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

export function readJournalSqlSweepCut(
  state: JournalSqlStatusContext,
  requestedTurn?: string
): HostUsageLimitCut | null {
  const latest = latestRequestBoundary(state, 0)
  const quota = usageLimitCutForBoundary(state, latest, 0)
  return quota && requestedTurn === quota.turnItemId
    ? quota
    : (readJournalSqlSignedOutContinue(state, 0, latest, quota) ?? quota)
}
export function readJournalSqlUsageLimitStopWithdrawal(
  state: JournalSqlStatusContext
): UsageLimitContinueIdentity | undefined {
  return usageLimitStopWithdrawal(readJournalSqlSweepCut(state))
}
