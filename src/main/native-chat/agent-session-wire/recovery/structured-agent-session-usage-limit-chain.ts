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

export type UsageLimitOnwardFailureReason = 'notSignedIn' | 'modelUnavailable'

export type UsageLimitOnwardFailure = {
  at: number
  fence?: number
  /** Count of consecutive failed host continues since the original usage-limit turn. */
  hops?: number
}

/** A cut as the host's sweep reads it: with the chain that led to it and the runtime fence that
 *  ran its turn, which names the account it hit. */
export type HostUsageLimitCut = NativeChatUsageLimitCut & {
  chain: number
  fence?: number
  /** Set when a host-tagged continue for this cut failed with notSignedIn on a switched-to account. */
  signedOut?: UsageLimitOnwardFailure
  /** Set when a host-tagged continue for this cut failed because a switched-to account refused the chat's model. */
  modelUnavailable?: UsageLimitOnwardFailure
}

export function readUsageLimitOnwardFailure(
  cut: Pick<HostUsageLimitCut, 'signedOut' | 'modelUnavailable'> | null | undefined
): (UsageLimitOnwardFailure & { reason: UsageLimitOnwardFailureReason }) | undefined {
  if (cut?.signedOut) {
    return { ...cut.signedOut, reason: 'notSignedIn' }
  }
  if (cut?.modelUnavailable) {
    return { ...cut.modelUnavailable, reason: 'modelUnavailable' }
  }
  return undefined
}

export const hasUsageLimitOnwardFailure = (
  cut: Pick<HostUsageLimitCut, 'signedOut' | 'modelUnavailable'> | null | undefined
): boolean => Boolean(cut?.signedOut || cut?.modelUnavailable)

/** Reads a chat's saved conversation without opening it, as main does for unopened chats. */
export async function readSavedUsageLimitCut(
  database: JournalSqlDatabase,
  id: string
): Promise<HostUsageLimitCut | null> {
  const epoch = await database.ensureSessionEpoch(id)
  return epoch === null ? null : journalSqlReads(database.readers, id).usageLimitCut()
}

/** Reads a chat's saved sweep cut, seeing through a signed-out host continue to the original cut. */
export async function readSavedUsageLimitSweepCut(
  database: JournalSqlDatabase,
  id: string
): Promise<HostUsageLimitCut | null> {
  const epoch = await database.ensureSessionEpoch(id)
  return epoch === null ? null : journalSqlReads(database.readers, id).usageLimitSweepCut()
}

/** Returns unopened sessions that are unmigrated or have a usage-limit status row at their current epoch,
 *  or null when the partial index is not yet built. */
export async function readUsageLimitCandidateSessions(
  database: Pick<JournalSqlDatabase, 'readOnly' | 'readers'>,
  sessionIds: readonly string[]
): Promise<string[] | null> {
  if (database.readOnly || sessionIds.length === 0) {
    return []
  }
  const result = await database.readers.database({
    kind: 'usage-limit-chats',
    sessionIds: [...sessionIds]
  })
  if (result.kind !== 'usage-limit-chats') {
    throw new Error('journal reader returned no usage-limit chats')
  }
  return result.sessionIds
}

export const CLEANUP_USAGE_LIMIT_MAX_SCAN_ROWS = 64

export type MigratedUsageLimitCutRead =
  | { kind: 'read'; cut: HostUsageLimitCut | null }
  | { kind: 'unmigrated' }
  | { kind: 'bounded' }

/** Read-only, signal-cancellable, row-bounded saved cut lookup that never promotes legacy journal conversion. */
export async function readMigratedSavedUsageLimitCut(
  database: Pick<JournalSqlDatabase, 'sessionEpoch' | 'readers'>,
  id: string,
  options?: { signal?: AbortSignal; maxRows?: number }
): Promise<MigratedUsageLimitCutRead> {
  const epoch = await database.sessionEpoch(id, options)
  if (epoch === null) {
    return { kind: 'unmigrated' }
  }
  const { bounded, cut } = await journalSqlReads(database.readers, id).usageLimitCutBounded(
    options?.maxRows ?? CLEANUP_USAGE_LIMIT_MAX_SCAN_ROWS,
    options
  )
  return bounded ? { kind: 'bounded' } : { kind: 'read', cut }
}
