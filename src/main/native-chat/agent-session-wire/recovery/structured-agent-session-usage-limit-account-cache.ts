import {
  NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS,
  type NativeChatUsageLimitCut
} from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import { cancelsCut } from './structured-agent-session-usage-limit-disposition'
import {
  switchFreeIdentity,
  type HostUsageLimitCut,
  type SwitchReset,
  type UsageLimitHoldCut
} from './structured-agent-session-usage-limit-chain'
import type { AccountQuotaDemand } from '#shared/agent-accounts/next-account-in-order'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import { agyRecordResumeCursor } from '../../../antigravity/accounts/agy-quota-group'
import { readAgyConversationBackend } from '../../../antigravity/sessions/agy-conversation-backend'
import { failedContinueFence } from '../../../providers/accounts/automatic-switch-onward'
import {
  isAccountHoldSchedulable,
  withMovedCutReset
} from './structured-agent-session-usage-limit-account-schedule'
import type {
  UsageLimitAccountLabel,
  UsageLimitAccountVerdict,
  UsageLimitAccountScope
} from './structured-agent-session-usage-limit-account-types'
import {
  sameAccountHome,
  usageLimitCutLaunch,
  type UsageLimitRelaunchedCuts
} from './structured-agent-session-usage-limit-relaunch'
import type { UsageLimitSavedAccountMove } from './structured-agent-session-usage-limit-saved-accounts'

export type UsageLimitAccountMove = {
  cut: string
  to: AgentSessionAccountHome
  targetHold?: (now: number) => number | null | undefined
  at: number
  blockedUntil?: number
} & Partial<UsageLimitSavedAccountMove> &
  /** The account moved to, when it is out of quota too; its label is '' when it has none. */
  Partial<UsageLimitAccountLabel>

/** Keep the first observed move time while the cut, target and target quota stay the same. */
export function noteAccountMove(
  moves: Map<string, UsageLimitAccountMove>,
  id: string,
  args: {
    cut: string
    to: AgentSessionAccountHome | null
    now: number
    savedMove: UsageLimitSavedAccountMove | null
    selected?: string
    group: string | AccountQuotaDemand
    targetHold?: AutomaticSwitchAdapter['targetHold']
    label: (account: string) => UsageLimitAccountLabel | undefined
  }
): void {
  const { cut, to, now, savedMove, selected, group, targetHold, label } = args
  if (!to) {
    moves.delete(id)
    return
  }
  const move: UsageLimitAccountMove = {
    cut,
    to,
    at: savedMove?.limitedUntil ?? now,
    ...savedMove,
    account: selected,
    targetHold: targetHold ? (time) => targetHold(selected, group, time) : undefined
  }
  const prior = moves.get(id)
  if (
    prior?.cut !== move.cut ||
    !sameAccountHome(prior.to, move.to) ||
    prior.account !== move.account ||
    prior.limitedUntil !== move.limitedUntil
  ) {
    const info =
      savedMove?.limitedUntil !== undefined
        ? (label(savedMove.account) ?? { label: '' })
        : undefined
    moves.set(id, { ...move, ...info })
  } else {
    prior.targetHold = move.targetHold
  }
}

export function accountSwitchReset<T extends NativeChatUsageLimitCut & { switchOnly?: true }>(
  id: string,
  cut: T,
  moved: ReadonlyMap<string, UsageLimitAccountMove>,
  relaunched: UsageLimitRelaunchedCuts
): T & SwitchReset {
  const at = cut.switchOnly ? undefined : relaunched.at(id, switchFreeIdentity(cut))
  return withMovedCutReset(
    moved.get(id) ?? (at ? { cut: switchFreeIdentity(cut), at } : undefined),
    cut
  )
}

export function accountSwitchRoom(
  id: string,
  cut: NativeChatUsageLimitCut & SwitchReset,
  providers: ReadonlyMap<string, string>,
  scopes: ReadonlyMap<string, UsageLimitAccountScope | undefined>,
  relaunched: UsageLimitRelaunchedCuts,
  now: number,
  demands?: ReadonlyMap<string, AccountQuotaDemand>
): void {
  relaunched.askForRoom({
    id,
    cut,
    provider: providers.get(id),
    scope: scopes.get(id),
    now,
    demand: demands?.get(id)
  })
}

export function accountMoveSchedule(
  moved: UsageLimitAccountMove | undefined,
  limited: UsageLimitHoldCut,
  now: number
) {
  const movedCut = moved?.cut === switchFreeIdentity(limited)
  const blocked = movedCut ? moved.targetHold?.(now) : undefined
  // Retain an elapsed deadline for the post-reset reading wait and overdue window.
  if (movedCut) {
    if (typeof blocked === 'number') {
      moved.blockedUntil = blocked
    } else if (moved.blockedUntil !== undefined && moved.blockedUntil > now) {
      moved.blockedUntil = undefined
    }
  }
  const cut = movedCut
    ? {
        ...limited,
        resetsAt: Math.max(
          moved.blockedUntil ?? 0,
          moved.limitedUntil ?? Math.min(limited.resetsAt, moved.at)
        )
      }
    : limited
  const outOfQuota =
    movedCut && moved.label !== undefined && moved.limitedUntil !== undefined
      ? { limitedAccount: moved.label, limitedAccountMethod: moved.method }
      : {}

  return {
    cut,
    movedCut,
    blocked,
    outOfQuota:
      blocked !== undefined && !moved?.renewed ? { ...outOfQuota, spentHost: true } : outOfQuota
  }
}

export function untrackedAccountVerdict(
  resetsAt: number,
  unknownReset: boolean,
  awaitingRoom: boolean,
  label: Pick<UsageLimitAccountVerdict, 'limitedAccount' | 'limitedAccountMethod'>
): UsageLimitAccountVerdict {
  return {
    resetsAt,
    unknownReset,
    awaitingReading: false,
    awaitingRoom,
    releasedByRoom: false,
    ...label
  }
}

// A move can be observed in the same millisecond as the stop. Only provider resets
// have to be strictly later. Keep the journal and published times unchanged.
export function isMoveSchedulable(
  cut: NativeChatUsageLimitCut & SwitchReset,
  now: number,
  moved: UsageLimitAccountMove | undefined,
  verdict: Parameters<typeof isAccountHoldSchedulable>[2]
): cut is NativeChatUsageLimitCut & { resetsAt: number; turnEndedAt: number } {
  if (
    moved?.cut !== switchFreeIdentity(cut) ||
    cut.turnEndedAt !== moved.at ||
    (!cut.resetFromSwitch && (cut.resetsAt ?? 0) <= moved.at)
  ) {
    return isAccountHoldSchedulable(cut, now, verdict)
  }
  if (cut.resetsAt === undefined || !Number.isFinite(cut.resetsAt)) {
    return false
  }
  const { resetsAt } = verdict({ ...cut, resetsAt: cut.resetsAt })
  return (
    Number.isFinite(resetsAt) &&
    resetsAt >= moved.at &&
    now - Math.max(cut.resetsAt, resetsAt) <= NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS
  )
}

export function cutRefForMovedCheck<
  T extends { turnItemId: string; resetsAt?: number; signedOut?: { at: number } } & SwitchReset
>(cut: T): { turnItemId: string; resetsAt?: number; signedOut?: { at: number } } {
  return cut.resetFromSwitch
    ? { turnItemId: cut.turnItemId, ...(cut.signedOut ? { signedOut: cut.signedOut } : {}) }
    : cut
}

// Once the account walk ends, only the latest real quota can schedule a timed retry.
export function timedQuota(
  deps: UsageLimitSweepDeps,
  id: string,
  cut: HostUsageLimitCut
): HostUsageLimitCut {
  const failure = cut.signedOut
  if (failure?.cause === 'model-unavailable') {
    const record = deps.host.store.getRecord(id)
    const adapter = deps.host.usageLimitAutoContinue?.automaticSwitchAdapters?.get('antigravity')
    const account = usageLimitCutLaunch(record, failedContinueFence(record, cut)).accountId
    const model =
      failure.model ?? readAgyConversationBackend(agyRecordResumeCursor(record) ?? undefined)?.model
    const key = `${id}:${switchFreeIdentity(cut)}`
    if (
      account &&
      model &&
      adapter?.recordModelRefusal?.(account, model, key, failure.at, deps.now()) &&
      cut.resetsAt !== undefined &&
      !cut.switchOnly
    ) {
      return { ...cut, signedOut: undefined, modelReturn: true }
    }
    return cut
  }
  if (failure?.cause !== 'quota' || !failure.turnItemId || failure.resetsAt === undefined) {
    return cut
  }
  const record = deps.host.store.getRecord(id)
  const auto = deps.host.usageLimitAutoContinue
  if (
    record?.provider !== 'antigravity' ||
    !auto ||
    cancelsCut(record.usageLimitContinueCancel, cut)
  ) {
    return cut
  }
  const failed = usageLimitCutLaunch(record, failure.fence).accountId
  const adapter = auto.automaticSwitchAdapters?.get(record.provider)
  if (
    !failed ||
    (auto.launchAccountId?.(record) !== failed && followMove(deps, id, cut)) ||
    (deps.accountSwitch?.active() &&
      adapter &&
      (cut.turnEndedAt ?? 0) > adapter.after() &&
      adapter.onwardAccount?.(`${id}:${switchFreeIdentity(cut)}`, record, failed))
  ) {
    return cut
  }
  return {
    turnItemId: failure.turnItemId,
    replyTurnItemId: cut.turnItemId,
    turnEndedAt: failure.at,
    fence: failure.fence,
    resetsAt: failure.resetsAt,
    chain: 1
  }
}

export function followMove(
  deps: UsageLimitSweepDeps,
  id: string,
  cut: HostUsageLimitCut,
  commit = false
) {
  const record = deps.host.store.getRecord(id)
  if (
    record?.provider !== 'antigravity' ||
    record.location.wslDistro !== null ||
    !deps.accountSwitch?.active() ||
    !cut.turnEndedAt
  ) {
    return false
  }
  const source = usageLimitCutLaunch(
    record,
    cut.signedOut?.cause === 'model-unavailable'
      ? failedContinueFence(record, cut)
      : (cut.signedOut?.fence ?? cut.fence)
  ).accountId
  const adapter = deps.host.usageLimitAutoContinue?.automaticSwitchAdapters?.get(record.provider)
  return (
    !!source &&
    adapter?.followHostMove?.(
      `${id}:${switchFreeIdentity(cut)}`,
      source,
      cut.turnEndedAt,
      !!cut.signedOut,
      commit
    ) === true
  )
}

export function isFreeMove(
  moved: UsageLimitAccountMove | undefined,
  cut: NativeChatUsageLimitCut & SwitchReset
): boolean {
  return moved?.cut === switchFreeIdentity(cut) && moved.limitedUntil === undefined
}
