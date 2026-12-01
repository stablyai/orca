import { createHash } from 'node:crypto'
import type { JournalSqlDatabase } from '../../agent-session-journal/database/journal-sql-database'
import { journalSqlReads } from '../../agent-session-journal/journal-sql-reads'
import type { NativeChatUsageLimitCut } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'

/** Automatic continues a chain may spend before Orca leaves the chat to the person. */
export const USAGE_LIMIT_CONTINUE_CHAIN_LIMIT = 5

export const usageLimitContinueIdentity = (
  cut: Pick<NativeChatUsageLimitCut, 'turnItemId' | 'resetsAt'>
): string => JSON.stringify([cut.turnItemId, cut.resetsAt])

/** Set on a cut whose reset is the time its chat moved accounts (see `withSwitchReset`). */
export type SwitchReset = { resetFromSwitch?: true }

/** The identity of the cut as its journal reads, before a switch stood in for its reset. */
export const switchFreeIdentity = (
  cut: Pick<NativeChatUsageLimitCut, 'turnItemId' | 'resetsAt'> & SwitchReset
): string => usageLimitContinueIdentity(cut.resetFromSwitch ? { turnItemId: cut.turnItemId } : cut)

/** Names the cut an automatic continue answers; its message id carries this, so the journal keeps the chain. */
export const usageLimitContinueTag = (
  cut: Pick<NativeChatUsageLimitCut, 'turnItemId' | 'resetsAt'>
) => createHash('sha256').update(usageLimitContinueIdentity(cut)).digest('hex').slice(0, 16)

/** `<13-digit time>-<tag><16 random hex>`, as the sweep writes it. */
export function usageLimitContinueMessageId(at: number, tag: string, random: string): string {
  return `${Math.trunc(at).toString().padStart(13, '0')}-${tag}${random}`
}

/** A cut as the host's sweep reads it: with the chain that led to it and the runtime fence that
 *  ran its turn, which names the account it hit. */
export type HostUsageLimitCut = NativeChatUsageLimitCut & { chain: number; fence?: number }

/** Reads a chat's saved conversation without opening it, as main does for unopened chats. */
export async function readSavedUsageLimitCut(
  database: JournalSqlDatabase,
  id: string
): Promise<HostUsageLimitCut | null> {
  const epoch = await database.ensureSessionEpoch(id)
  return epoch === null ? null : journalSqlReads(database.readers, id).usageLimitCut()
}

export type MigratedUsageLimitCutRead =
  | { kind: 'read'; cut: HostUsageLimitCut | null }
  | { kind: 'unmigrated' }

/** Read-only, signal-cancellable saved cut lookup that never promotes legacy journal conversion. */
export async function readMigratedSavedUsageLimitCut(
  database: Pick<JournalSqlDatabase, 'sessionEpoch' | 'readers'>,
  id: string,
  options?: { signal?: AbortSignal }
): Promise<MigratedUsageLimitCutRead> {
  const epoch = await database.sessionEpoch(id, options)
  if (epoch === null) {
    return { kind: 'unmigrated' }
  }
  return {
    kind: 'read',
    cut: await journalSqlReads(database.readers, id).usageLimitCut(options)
  }
}

import { cancelsCut } from './structured-agent-session-usage-limit-disposition'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { publishedUsageLimitContinue } from './structured-agent-session-usage-limit-published'

export function resolvePublishedUsageLimitState(args: {
  cut: HostUsageLimitCut & { resetsAt: number }
  hold: ReturnType<UsageLimitAccountHolds['verdict']>
  cancel: Parameters<typeof cancelsCut>[0]
  attempt: { identity: string; count: number; unconfirmed?: boolean } | undefined
  eligible: boolean
}): AgentSessionStatusSummary['usageLimitContinue'] {
  const { cut, hold, cancel, attempt, eligible } = args
  const state = cancelsCut(cancel, cut)
    ? 'cancelled'
    : cut.chain >= USAGE_LIMIT_CONTINUE_CHAIN_LIMIT ||
        (attempt?.identity === switchFreeIdentity(cut) &&
          (attempt.count >= 5 || attempt.unconfirmed))
      ? 'failed'
      : eligible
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
    isScheduledOrEligible: (cut) => readState(id, cut)?.state === 'scheduled' || eligible(id, cut)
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
    if (migrated.kind === 'unmigrated') {
      return 'unavailable'
    }
    cut = migrated.cut && args.withSwitchReset(migrated.cut)
  } else {
    return 'unavailable'
  }
  if (!cut || args.isCancelled(cut)) {
    return 'none'
  }
  return args.isScheduledOrEligible(cut) ? 'waiting' : 'none'
}
