import type {
  HostUsageLimitCut,
  MigratedUsageLimitCutRead,
  SwitchReset
} from './structured-agent-session-usage-limit-chain'
import {
  switchFreeIdentity,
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

/** Everything but a reset to wait for: Orca would continue this cut once it has one. */
export function usageLimitCutContinuable(
  host: Pick<UsageLimitContinueDeps['host'], 'store' | 'usageLimitAutoContinue'>,
  id: string,
  cut: HostUsageLimitCut
): boolean {
  const record = host.store.getRecord(id)
  return (
    cut.chain < USAGE_LIMIT_CONTINUE_CHAIN_LIMIT &&
    host.usageLimitAutoContinue?.isEnabled() === true &&
    record !== null &&
    record.location.executionHostId === host.store.hostId &&
    !host.usageLimitAutoContinue?.isWorkspaceAsleep(record.location.workspaceId) &&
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

export function createUsageLimitContinueReads({
  deps,
  cold,
  holds,
  attempts,
  enabled,
  continuable
}: {
  deps: UsageLimitContinueDeps
  cold: UsageLimitColdCuts
  holds: UsageLimitAccountHolds
  attempts: ReadonlyMap<string, UsageLimitContinueAttempt>
  enabled: () => boolean
  continuable: (id: string, cut: HostUsageLimitCut) => boolean
}) {
  const readState = (
    id: string,
    read: HostUsageLimitCut | null
  ): AgentSessionStatusSummary['usageLimitContinue'] => {
    const cut = read && holds.withSwitchReset(id, read)
    const now = deps.now()
    // If Orca can never continue this cut, the chat shows only the manual actions.
    if (!cut || !holds.schedulable(id, cut, now)) {
      return undefined
    }
    return resolvePublishedUsageLimitState({
      cut,
      hold: holds.verdict(id, cut, now),
      cancel: deps.host.store.getRecord(id)?.usageLimitContinueCancel,
      attempt: attempts.get(id),
      isEligible: () => continuable(id, cut)
    })
  }

  const cutDisposition = (id: string, turnItemId: string, cut: HostUsageLimitCut | null) => {
    const { store } = deps.host
    const record = store.getRecord(id)
    const attempt = attempts.get(id)
    return usageLimitCutDisposition({
      cut,
      turnItemId,
      continuable:
        cut !== null &&
        enabled() &&
        holds.schedulable(id, cut, deps.now()) &&
        record?.location.executionHostId === store.hostId &&
        isUsageLimitChatOpen(store, id),
      cancel: record?.usageLimitContinueCancel,
      attempt: cut && attempt?.identity === switchFreeIdentity(cut) ? attempt : undefined
    })
  }

  return {
    readState,
    disposition: async (id: string, turnItemId: string): Promise<UsageLimitCutDisposition> =>
      cutDisposition(id, turnItemId, await cold.read(id, true)),
    // Read the cut once and decide from live settings and attempts when the report is recorded.
    readTurn: async (id: string, turnItemId: string) => {
      const cut = await cold.read(id, true)
      return () => ({
        disposition: cutDisposition(id, turnItemId, cut),
        state: cut?.turnItemId === turnItemId ? readState(id, cut) : undefined
      })
    }
  }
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
