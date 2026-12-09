import type {
  HostUsageLimitCut,
  MigratedUsageLimitCutRead,
  SwitchReset
} from './structured-agent-session-usage-limit-chain'
import {
  switchFreeIdentity,
  usageLimitContinueIdentity as identity,
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT
} from './structured-agent-session-usage-limit-chain'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { publishedUsageLimitContinue } from './structured-agent-session-usage-limit-published'

/** Whether the connector requests a usage-limit cut owes still wait for its automatic continue
 *  (Phase 1 §1.5). */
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

/** Everything but a reset to wait for: Orca would continue this cut once it has one. */
export function usageLimitCutContinuable(
  host: Pick<UsageLimitContinueDeps['host'], 'store' | 'usageLimitAutoContinue'>,
  id: string,
  cut: HostUsageLimitCut,
  /** False skips the sleep lookup, for a caller whose next pass re-checks it. */
  checkSleep = true
): boolean {
  const record = host.store.getRecord(id)
  return (
    cut.chain < USAGE_LIMIT_CONTINUE_CHAIN_LIMIT &&
    host.usageLimitAutoContinue?.isEnabled() === true &&
    record !== null &&
    !cutPredatesProviderSwitch(record, cut) &&
    record.location.executionHostId === host.store.hostId &&
    (!checkSleep || !host.usageLimitAutoContinue?.isWorkspaceAsleep(record.location.workspaceId)) &&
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
  (cut.resetFromSwitch === true || cut.resetsAt === undefined || cancel.resetsAt === cut.resetsAt)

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
    cut.turnItemId !== facts.turnItemId ||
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

function isUsageLimitAttemptExhausted(
  cut: HostUsageLimitCut,
  attempt: UsageLimitContinueAttempt | undefined
): boolean {
  return (
    cut.chain >= USAGE_LIMIT_CONTINUE_CHAIN_LIMIT ||
    (attempt?.identity === switchFreeIdentity(cut) &&
      (attempt.count >= 5 || attempt.unconfirmed === true))
  )
}

export function resolvePublishedUsageLimitState(args: {
  cut: HostUsageLimitCut & { resetsAt: number }
  hold: ReturnType<UsageLimitAccountHolds['verdict']>
  cancel: Parameters<typeof cancelsCut>[0]
  attempt: UsageLimitContinueAttempt | undefined
  isEligible: () => boolean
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
  if (hold.awaitingRoom || (hold.unknownReset && state === 'scheduled')) {
    return undefined
  }
  return publishedUsageLimitContinue(cut, hold, state)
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

/** See usageLimitCutDisposition; the cut read as the journal stands now. */
export async function readUsageLimitDispositionForController(
  id: string,
  turnItemId: string,
  deps: Pick<UsageLimitContinueDeps, 'host' | 'now'>,
  cold: Pick<UsageLimitColdCuts, 'read'>,
  holds: Pick<UsageLimitAccountHolds, 'schedulable'>,
  attempts: ReadonlyMap<string, UsageLimitContinueAttempt>,
  enabled: boolean
): Promise<UsageLimitCutDisposition> {
  const raw = await cold.read(id, true)
  const record = deps.host.store.getRecord(id)
  const active = activeUsageLimitCut(record, raw)
  const cut = active && !active.signedOut ? active : null
  const attempt = attempts.get(id)
  return usageLimitCutDisposition({
    cut,
    turnItemId,
    continuable:
      cut !== null &&
      enabled &&
      holds.schedulable(id, cut, deps.now()) &&
      record?.location.executionHostId === deps.host.store.hostId &&
      isUsageLimitChatOpen(deps.host.store, id),
    cancel: record?.usageLimitContinueCancel,
    attempt: cut && attempt?.identity === switchFreeIdentity(cut) ? attempt : undefined
  })
}

export type UsageLimitCancelInput = { sessionId: string; turnItemId: string; resetsAt: number }

/** Writes a person's cancel or resume of the chat's current cut; another cut is left alone. */
export function updateUsageLimitCancel(
  ctx: { deps: UsageLimitContinueDeps; cold: UsageLimitColdCuts; holds: UsageLimitAccountHolds },
  input: UsageLimitCancelInput,
  write: (id: string, cut: { turnItemId: string; resetsAt: number }) => Promise<unknown>,
  allowSwitch = false
): Promise<void> {
  const { deps, cold, holds } = ctx
  return deps.serialize(input.sessionId, async () => {
    const record = deps.host.store.getRecord(input.sessionId)
    const read = activeUsageLimitCut(record, await cold.read(input.sessionId, true))
    const cut = read && holds.withSwitchReset(input.sessionId, read)
    const switched = allowSwitch && cut?.resetFromSwitch && cut.turnItemId === input.turnItemId
    if (!cut || (identity(cut) !== identity(input) && !switched)) {
      return
    }
    await write(input.sessionId, { turnItemId: input.turnItemId, resetsAt: input.resetsAt })
    if (allowSwitch) {
      const provider = deps.host.store.getRecord(input.sessionId)?.provider
      deps.host.usageLimitAutoContinue?.allowSwitchForCut?.(provider, cut.turnEndedAt)
    }
    deps.publish(input.sessionId)
  })
}
