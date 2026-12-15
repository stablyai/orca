import { createHash } from 'node:crypto'
import type { JournalSqlDatabase } from '../../agent-session-journal/database/journal-sql-database'
import { journalSqlReads } from '../../agent-session-journal/journal-sql-reads'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalTurnBody,
  readAgentJournalTurn
} from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentSessionLaunchedAccount } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  nativeChatUsageLimitOfRow,
  type NativeChatUsageLimitCut
} from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'

/** Automatic continues a chain may spend before Orca leaves the chat to the person. */
export const USAGE_LIMIT_CONTINUE_CHAIN_LIMIT = 5

export const usageLimitContinueIdentity = (
  cut: Pick<NativeChatUsageLimitCut, 'turnItemId' | 'resetsAt'>
): string => JSON.stringify([cut.turnItemId, cut.resetsAt])

/** Set on a cut whose reset is the time its chat moved accounts (see `withSwitchReset`). */
export type SwitchReset = { resetFromSwitch?: true; advancing?: true }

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
export type HostUsageLimitCut = NativeChatUsageLimitCut & {
  chain: number
  quota?: QuotaLineage
  fence?: number
  /** Immutable host-only launch account pinned to this root turn at first execution. */
  launchAccount?: AgentSessionLaunchedAccount
  /** Set when a host-tagged continue for this cut failed with notSignedIn on a switched-to account. */
  signedOut?: { at: number; fence?: number }
}

export type QuotaAccount = { id: string | null; home: string; reset?: number }
export type QuotaLineage = { visited: QuotaAccount[]; retries: number }

export function quotaSwitchEligible(cut: HostUsageLimitCut, provider?: string, count?: number) {
  if (cut.chain === 0) {
    return true
  }
  return (
    (provider === 'codex' || provider === 'claude') &&
    !cut.signedOut &&
    !!cut.quota &&
    cut.quota.visited.length <= (count ?? Infinity) &&
    cut.quota.retries <= USAGE_LIMIT_CONTINUE_CHAIN_LIMIT &&
    cut.chain === cut.quota.visited.length - 1 + cut.quota.retries
  )
}

export const ordinaryRetriesLeft = (cut: HostUsageLimitCut & SwitchReset) =>
  cut.advancing === true || (cut.quota?.retries ?? cut.chain) < USAGE_LIMIT_CONTINUE_CHAIN_LIMIT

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

/** Returns unopened sessions whose current epoch still has a running root turn, or null when unindexed. */
export async function readRunningRootCandidateSessions(
  database: Pick<JournalSqlDatabase, 'readOnly' | 'readers'>,
  sessionIds: readonly string[]
): Promise<string[] | null> {
  if (database.readOnly || sessionIds.length === 0) {
    return []
  }
  const result = await database.readers.database({
    kind: 'running-root-chats',
    sessionIds: [...sessionIds]
  })
  if (result.kind !== 'running-root-chats') {
    throw new Error('journal reader returned no running-root chats')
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

/** Completes a running root turn as a usage-limit failure if its usage-limit status row already committed. */
export async function repairRunningUsageLimitTurn(
  journal: AgentSessionJournal,
  fence: number
): Promise<boolean> {
  const running = await journal.reads.runningTurn({ root: true })
  const turn = readAgentJournalTurn(running?.item.body)
  if (!running || turn?.state !== 'running') {
    return false
  }
  const tail = await journal.history({ direction: 'tail', limit: 32 })
  const status = tail.result.ok
    ? tail.result.page.items.find(
        (row) =>
          row.turnScope?.kind === 'turn' &&
          row.turnScope.turnItemId === running.item.itemId &&
          nativeChatUsageLimitOfRow(row) !== null
      )
    : undefined
  if (!status) {
    return false
  }
  const { outcome: _outcome, completedAt: _completedAt, durationMs: _durationMs, ...kept } = turn
  const began = Math.max(turn.requestedAt ?? 0, turn.startedAt ?? 0)
  const completedAt =
    status.observedAt !== undefined ? Math.max(status.observedAt, began) : began || undefined
  await journal.appendLifecycleBatch({
    settlementId: `usage-limit-partial-commit:${running.item.itemId}`,
    fence,
    mutations: [
      {
        kind: 'item',
        itemId: running.item.itemId,
        body: agentJournalTurnBody({
          ...kept,
          state: 'completed',
          outcome: 'failure',
          ...(completedAt === undefined ? {} : { completedAt })
        }),
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ]
  })
  return true
}
