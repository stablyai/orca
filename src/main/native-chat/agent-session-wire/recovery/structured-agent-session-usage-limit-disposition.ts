import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type {
  HostUsageLimitCut,
  MigratedUsageLimitCutRead,
  SwitchReset
} from './structured-agent-session-usage-limit-chain'
import {
  attemptIdentity,
  matchesUsageLimitReply,
  usageLimitReplyTurns,
  isEligibleSwitchChain,
  switchFreeIdentity,
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT
} from './structured-agent-session-usage-limit-chain'
import { effectiveCutCooldownResetAt } from '#shared/agent-accounts/account-cooldown-codec'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import { publishedUsageLimitContinue } from './structured-agent-session-usage-limit-published'

/** Whether the connector requests a usage-limit cut owes still wait for its automatic continue. */
export type UsageLimitCutDisposition = 'pending' | 'ended' | 'ambiguous'

type OpenChats = {
  listVisibleSessionIds(): string[]
  listBackgroundSessionIds(): string[]
  isSessionTabVisible(id: string): boolean
  isSessionInBackground(id: string): boolean
}

/** Chats still open: those with a tab, and tabless ones nobody closed (bot and worker chats). */
export const openUsageLimitChats = (store: OpenChats): string[] => [
  ...new Set([...store.listVisibleSessionIds(), ...store.listBackgroundSessionIds()])
]

export const isUsageLimitChatOpen = (store: OpenChats, id: string): boolean =>
  store.isSessionTabVisible(id) || store.isSessionInBackground(id)

/** True when a cut came from an earlier provider before an in-chat harness switch. */
export function cutPredatesProviderSwitch(
  record: { providerSwitchedAtFence?: number } | null | undefined,
  cut: Pick<HostUsageLimitCut, 'fence'> | null | undefined
): boolean {
  return (
    record?.providerSwitchedAtFence !== undefined &&
    cut?.fence !== undefined &&
    cut.fence < record.providerSwitchedAtFence
  )
}

/** True once a person moved the chat off the model that hit the limit. A one-off message model, a
 *  reported default or an agent's own change leaves no pick, so mail still waits. */
export function cutPredatesModelSwitch(
  record: Pick<AgentSessionRecord, 'options' | 'lastModelPick'> | null | undefined,
  cut: Pick<HostUsageLimitCut, 'model' | 'turnStartedAt' | 'turnEndedAt'> | null | undefined
): boolean {
  const model = record?.options?.model
  const pick = record?.lastModelPick
  const since = cut?.turnStartedAt ?? cut?.turnEndedAt
  return (
    model !== undefined &&
    since !== undefined &&
    pick?.toModel === model &&
    pick.changedBy.at > since &&
    model !== (cut?.model ?? pick.fromModel)
  )
}

/** A person's model pick gives the scheduled continue one try per chain before the reset, unless the
 *  limit covers every model or the account's reading shows no room. */
export function usageLimitContinueReadiness(
  store: Pick<UsageLimitContinueDeps['host']['store'], 'getRecord'>,
  holds: UsageLimitAccountHolds,
  attempts: ReadonlyMap<string, UsageLimitContinueAttempt>,
  id: string,
  cut: HostUsageLimitCut & { resetsAt: number },
  now: number,
  sweep?: { retryAt: number }
): ReturnType<UsageLimitAccountHolds['readiness']> {
  const readiness = holds.readiness(id, cut, now, sweep)
  return readiness !== 'queue_or_busy' &&
    !cut.signedOut &&
    !cut.switchOnly &&
    cut.chain === 0 &&
    !attempts.get(id)?.count &&
    !wholeAccountStillSpent(cut, now) &&
    !holds.readsSpent(id, now) &&
    cutPredatesModelSwitch(store.getRecord(id), cut)
    ? 'ready'
    : readiness
}

/** Filters out cuts superseded by an in-chat harness switch. */
export function activeUsageLimitCut(
  record: { providerSwitchedAtFence?: number } | null | undefined,
  read: HostUsageLimitCut | null
): HostUsageLimitCut | null {
  return read && !cutPredatesProviderSwitch(record, read) ? read : null
}

/** True when a cut still blocks the chat (no reset time yet, unknown reset, or reset in the future). */
export function isUsageLimitCutStillBlocked(
  id: string,
  read: HostUsageLimitCut | null,
  holds: UsageLimitAccountHolds,
  now: number
): boolean {
  const cut = read && holds.withSwitchReset(id, read)
  if (!cut || cut.resetsAt === undefined) {
    return Boolean(cut)
  }
  const hold = holds.verdict(id, { ...cut, resetsAt: cut.resetsAt }, now)
  return hold.unknownReset || hold.resetsAt > now
}

/** False once reset, for one model's limit and for an unnamed one: subagents may be working. */
export function wholeAccountStillSpent(cut: HostUsageLimitCut & SwitchReset, now: number): boolean {
  const spent = cut.blockers?.filter(
    (b) => b.provider === 'codex' || b.scope === '5h' || b.scope === '7d'
  )
  if (!spent?.length && cut.window !== 'session' && cut.window !== 'weekly') {
    return false
  }
  // A switch's time only stands in for a reset the limit never named.
  const resetsAt = cut.resetFromSwitch ? undefined : cut.resetsAt
  const limit = { resetsAt, turnEndedAt: cut.turnEndedAt ?? now }
  return effectiveCutCooldownResetAt(limit, now, spent) > now
}

export function usageLimitAsleep(
  auto: UsageLimitContinueDeps['host']['usageLimitAutoContinue'],
  record: ReturnType<UsageLimitContinueDeps['host']['store']['getRecord']>
): boolean {
  return (
    !!record &&
    auto?.isWorkspaceAsleep(
      record.location.workspaceId,
      undefined,
      record.sleptAt === undefined
    ) === true
  )
}

/** A person picked an account after this cut's turn ended. */
export function pickedAfterCut(
  { store, usageLimitAutoContinue: auto }: UsageLimitContinueDeps['host'],
  id: string,
  cut: Pick<HostUsageLimitCut, 'turnEndedAt'>
): boolean {
  const provider = store.getRecord(id)?.provider
  const floor = provider && auto?.manualSwitchAt?.(provider)
  return !!floor && !!cut.turnEndedAt && cut.turnEndedAt <= floor
}

// A manual pick does not grant consent to run the independent reset timer early.
export function waitingForManualContinue(
  deps: Pick<UsageLimitContinueDeps, 'host' | 'now'>,
  holds: UsageLimitAccountHolds,
  id: string,
  cut: HostUsageLimitCut & SwitchReset
) {
  return (
    pickedAfterCut(deps.host, id, cut) &&
    (cut.resetFromSwitch || (cut.resetsAt ?? Infinity) > deps.now()) &&
    holds.movesAccount(id, cut)
  )
}

/** Everything but a reset to wait for: Orca would continue this cut once it has one. */
export function usageLimitCutContinuable(
  host: Pick<
    UsageLimitContinueDeps['host'],
    'store' | 'usageLimitAutoContinue' | 'ephemeralSession'
  >,
  id: string,
  cut: HostUsageLimitCut,
  selected = false
): boolean {
  const record = host.store.getRecord(id)
  return (
    cut.chain < USAGE_LIMIT_CONTINUE_CHAIN_LIMIT &&
    (selected || host.usageLimitAutoContinue?.isEnabled(record?.provider) === true) &&
    host.ephemeralSession?.(id) !== true &&
    record !== null &&
    // Imported turns have no local owner. Only a new limit here can restart a moved chat.
    !(cut.fence === 0 && 'movedFrom' in record) &&
    !cutPredatesProviderSwitch(record, cut) &&
    record.location.executionHostId === host.store.hostId &&
    !usageLimitAsleep(host.usageLimitAutoContinue, record) &&
    host.usageLimitAutoContinue?.isSupersededRun?.(id, cut.turnEndedAt) !== true &&
    isUsageLimitChatOpen(host.store, id) &&
    !cancelsCut(record.usageLimitContinueCancel, cut)
  )
}

type Cancel = { turnItemId: string; resetsAt: number } | undefined

/** A person's cancel of this very cut. A switch's or room's time is not kept, so a cut whose
 *  reset they stand in for, or would once seen, matches by turn. */
export const cancelsCut = (
  cancel: Cancel,
  cut: Pick<HostUsageLimitCut, 'turnItemId' | 'resetsAt'> & SwitchReset
) =>
  cancel?.turnItemId === cut.turnItemId &&
  (cut.resetFromSwitch === true ||
    cut.resetsAt === undefined ||
    cancel.resetsAt === 0 ||
    cancel.resetsAt === cut.resetsAt)

/** Pending through a temporary hold (asleep workspace, moving attribution, an unread reset);
 *  ambiguous after a send that threw unconfirmed; ended once no continue will come for this cut:
 *  cancelled, chain or attempt budget spent, setting off, passed to another host, or chat closed. */
export function usageLimitCutDisposition(facts: {
  cut: HostUsageLimitCut | null
  turnItemId: string
  /** Every standing condition a continue needs: setting on, this host's, chat open, schedulable. */
  continuable: boolean
  cancel: Cancel
  attempt: { count: number; unconfirmed?: boolean } | undefined
}): UsageLimitCutDisposition {
  const { cut, attempt } = facts
  if (
    !cut ||
    !matchesUsageLimitReply(cut, facts.turnItemId) ||
    !facts.continuable ||
    cut.chain >= USAGE_LIMIT_CONTINUE_CHAIN_LIMIT ||
    cancelsCut(facts.cancel, cut) ||
    (attempt?.count ?? 0) >= 5
  ) {
    return 'ended'
  }
  return attempt?.unconfirmed ? 'ambiguous' : 'pending'
}

export type UsageLimitContinueAttempt = {
  identity: string
  count: number
  unconfirmed?: boolean
}

export const canRetryUsageLimitAttempt = (attempt?: UsageLimitContinueAttempt) =>
  !attempt?.unconfirmed && (attempt?.count ?? 0) < 5

export function isUsageLimitAttemptExhausted(
  cut: HostUsageLimitCut,
  attempt: UsageLimitContinueAttempt | undefined
): boolean {
  return (
    cut.chain >= USAGE_LIMIT_CONTINUE_CHAIN_LIMIT ||
    (attempt?.identity === attemptIdentity(cut) && !canRetryUsageLimitAttempt(attempt))
  )
}

export function resolvePublishedUsageLimitState(args: {
  cut: HostUsageLimitCut & { resetsAt: number } & SwitchReset
  hold: ReturnType<UsageLimitAccountHolds['verdict']>
  cancel: Parameters<typeof cancelsCut>[0]
  attempt: UsageLimitContinueAttempt | undefined
  isEligible: () => boolean
  record?: ReturnType<UsageLimitContinueDeps['host']['store']['getRecord']>
  auto?: UsageLimitContinueDeps['host']['usageLimitAutoContinue']
  now?: number
}): AgentSessionStatusSummary['usageLimitContinue'] {
  const { cut, hold, cancel, attempt, isEligible } = args
  // Keep cancellation short-circuited before isEligible() so cancelled chats never scan sleeping worktrees.
  const state = cancelsCut(cancel, cut)
    ? 'cancelled'
    : isUsageLimitAttemptExhausted(cut, attempt)
      ? 'failed'
      : isEligible()
        ? 'scheduled'
        : 'off'
  // A move's time stands in for the reset, so published alone it would read as room on a spent account.
  if (hold.awaitingRoom || (hold.unknownReset && (state === 'scheduled' || cut.resetFromSwitch))) {
    return undefined
  }
  const published = publishedUsageLimitContinue(cut, hold, state)
  const chainEligible =
    args.record?.provider === 'antigravity' ? cut.chain === 0 : isEligibleSwitchChain(cut.chain)
  const canSwitch =
    chainEligible &&
    published?.state === 'scheduled' &&
    (!published.limitedAccount || hold.spentHost)
  const earlier =
    canSwitch &&
    !hold.unknownReset &&
    args.record?.location.wslDistro === null &&
    args.now !== undefined
      ? args.auto?.earliestSwitchResetAt?.(
          hold.spentHost ? { ...args.record, launchedAccount: undefined } : args.record,
          args.now,
          cut.turnEndedAt
        )
      : undefined
  return earlier &&
    args.now !== undefined &&
    earlier > args.now &&
    earlier < (published!.continueAt ?? published!.resetsAt)
    ? { ...published!, switchResetAt: earlier }
    : published
}

/** Clients never call a picked account ready unless it shows room. Its time is the one the sweep
 *  waits for: the first reset, or the picked account's own when that comes later. */
export function resolveUsageLimitPick(args: {
  deps: Pick<UsageLimitContinueDeps, 'host' | 'now'>
  holds: UsageLimitAccountHolds
  attempts: ReadonlyMap<string, UsageLimitContinueAttempt>
  id: string
  active: HostUsageLimitCut | null
}): AgentSessionStatusSummary['usageLimitPick'] {
  const { deps, holds, attempts, id, active } = args
  const { host } = deps
  if (
    !active ||
    active.signedOut ||
    active.switchOnly ||
    host.ephemeralSession?.(id) === true ||
    !pickedAfterCut(host, id, active)
  ) {
    return undefined
  }
  const now = deps.now()
  const cut = holds.withSwitchReset(id, active)
  const account = holds.movedWithoutRoom(id, cut, now)
  if (!account) {
    return undefined
  }
  const planned =
    !cut.resetFromSwitch &&
    // Before usageLimitCutContinuable, so a cancelled chat never scans sleeping worktrees.
    !cancelsCut(host.store.getRecord(id)?.usageLimitContinueCancel, cut) &&
    usageLimitCutContinuable(host, id, cut) &&
    !isUsageLimitAttemptExhausted(cut, attempts.get(id)) &&
    host.chatPaused?.(id) !== true &&
    holds.schedulable(id, cut, now)
      ? {
          at: cut.resetsAt,
          hold: holds.verdict(id, { ...cut, chain: Math.max(cut.chain, 1) }, now)
        }
      : undefined
  return {
    turnItemId: cut.turnItemId,
    ...(account.label ? { account: account.label } : {}),
    ...(account.method ? { accountMethod: account.method } : {}),
    ...(account.spent ? { spent: true as const } : {}),
    ...(planned && !planned.hold.unknownReset
      ? { autoAt: Math.max(planned.at, planned.hold.resetsAt) }
      : {})
  }
}

export function usageLimitCutStanding(
  host: UsageLimitContinueDeps['host'],
  id: string,
  cut: HostUsageLimitCut & SwitchReset,
  record = host.store.getRecord(id)
): boolean {
  return (
    cut.chain < USAGE_LIMIT_CONTINUE_CHAIN_LIMIT &&
    host.usageLimitAutoContinue?.isEnabled(record?.provider) === true &&
    host.ephemeralSession?.(id) !== true &&
    record?.location.executionHostId === host.store.hostId &&
    host.usageLimitAutoContinue?.isSupersededRun?.(id, cut.turnEndedAt) !== true &&
    isUsageLimitChatOpen(host.store, id) &&
    !cancelsCut(record?.usageLimitContinueCancel, cut)
  )
}

export function readUsageLimitCutDispositionForController(
  id: string,
  turnItemId: string,
  deps: UsageLimitContinueDeps,
  cold: UsageLimitColdCuts,
  holds: UsageLimitAccountHolds,
  attempts: ReadonlyMap<string, UsageLimitContinueAttempt>,
  switching: (id: string, cut: HostUsageLimitCut) => boolean
): Promise<{ disposition: UsageLimitCutDisposition; turnItemId: string }> {
  return cold.read(id, true, 'fresh').then((raw) => {
    const record = deps.host.store.getRecord(id)
    const active = activeUsageLimitCut(record, raw)
    if (active?.signedOut && matchesUsageLimitReply(active, turnItemId) && switching(id, active)) {
      return { disposition: 'pending', turnItemId: active.turnItemId }
    }
    const cut = active && !active.signedOut ? active : null
    const attempt = attempts.get(id)
    const disposition = usageLimitCutDisposition({
      cut,
      turnItemId,
      continuable:
        cut !== null &&
        usageLimitCutStanding(deps.host, id, cut, record) &&
        holds.schedulable(id, cut, deps.now()),
      cancel: record?.usageLimitContinueCancel,
      attempt: cut && attempt?.identity === switchFreeIdentity(cut) ? attempt : undefined
    })
    return { disposition, turnItemId: cut ? usageLimitReplyTurns(cut).turnId : turnItemId }
  })
}

export async function readCleanupUsageLimitWaitForController(
  id: string,
  options: { signal?: AbortSignal } | undefined,
  deps: UsageLimitContinueDeps,
  cold: UsageLimitColdCuts,
  holds: UsageLimitAccountHolds,
  attempts: ReadonlyMap<string, UsageLimitContinueAttempt>,
  readState: (
    id: string,
    cut: HostUsageLimitCut | null
  ) => AgentSessionStatusSummary['usageLimitContinue'],
  eligible: (id: string, cut: HostUsageLimitCut) => boolean
): Promise<'waiting' | 'none' | 'unavailable'> {
  return evaluateCleanupUsageLimitWait({
    id,
    options,
    isCachedOrLoaded: deps.sessions.has(id) || cold.has(id),
    readCachedOrLoaded: () => cold.read(id, false),
    readMigrated: deps.readMigratedSavedCut,
    withSwitchReset: (cut) => holds.withSwitchReset(id, cut),
    isCancelled: (cut) => cancelsCut(deps.host.store.getRecord(id)?.usageLimitContinueCancel, cut),
    isScheduledOrEligible: (cut) => {
      if (isUsageLimitAttemptExhausted(cut, attempts.get(id))) {
        return false
      }
      const published = readState(id, cut)?.state
      if (published === 'failed' || published === 'cancelled' || published === 'off') {
        return false
      }
      return published === 'scheduled' || eligible(id, cut)
    }
  })
}

export async function evaluateCleanupUsageLimitWait(args: {
  id: string
  options?: { signal?: AbortSignal }
  isCachedOrLoaded: boolean
  readCachedOrLoaded: () => Promise<HostUsageLimitCut | null>
  readMigrated?: (
    id: string,
    options?: { signal?: AbortSignal }
  ) => Promise<MigratedUsageLimitCutRead>
  withSwitchReset: (cut: HostUsageLimitCut) => HostUsageLimitCut
  isCancelled: (cut: HostUsageLimitCut) => boolean
  isScheduledOrEligible: (cut: HostUsageLimitCut) => boolean
}): Promise<'waiting' | 'none' | 'unavailable'> {
  if (args.options?.signal?.aborted) {
    return 'unavailable'
  }
  let cut: HostUsageLimitCut | null
  if (args.isCachedOrLoaded) {
    cut = await args.readCachedOrLoaded()
  } else if (args.readMigrated) {
    const migrated = await args.readMigrated(args.id, args.options)
    if (migrated.kind !== 'read') {
      return 'unavailable'
    }
    cut = migrated.cut && args.withSwitchReset(migrated.cut)
  } else {
    return 'unavailable'
  }
  if (args.options?.signal?.aborted) {
    return 'unavailable'
  }
  if (!cut || args.isCancelled(cut)) {
    return 'none'
  }
  return args.isScheduledOrEligible(cut) ? 'waiting' : 'none'
}
