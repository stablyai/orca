import { randomUUID } from 'node:crypto'
import type { AgentSessionJournalIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalDomainImportHeader } from '../journal-domain-import'
import type { JournalSqlReaderPool } from '../journal-sql-reader-pool'
import type { JournalWriterCommit } from '../journal-writer-changes'
import type { JournalWriterEffect } from '../journal-writer-effects'
import type { JournalSqlStoredRecords } from '../journal-sql-database-read'
import type { DeletedChat } from '../../chat-deletion/deleted-chats'

const NON_INSERTING_PR_WATCH_EFFECTS = new Set([
  'active',
  'retire',
  'delete-chats',
  'end',
  'delete-moved',
  'delete-head'
])

/** Tracks startup-empty table flags captured during `records-install` to avoid spawning reader utility processes. */
export class JournalStartupInstallCache {
  private deletedChats: DeletedChat[] | undefined
  emptyAtInstall = false
  prWatchEmpty = false
  connectorRepliesEmpty = false

  capture(stored: JournalSqlStoredRecords): void {
    this.deletedChats = stored.deletedChats ?? this.deletedChats
    this.emptyAtInstall = stored.emptyForStartupMaintenance ?? this.emptyAtInstall
    this.prWatchEmpty = stored.prWatchEmpty ?? this.prWatchEmpty
    this.connectorRepliesEmpty = stored.connectorRepliesEmpty ?? this.connectorRepliesEmpty
  }

  consumeDeletedChats(): DeletedChat[] | null {
    const cached = this.deletedChats
    this.deletedChats = undefined
    return cached ?? null
  }

  onEffects(effects: readonly JournalWriterEffect[]): void {
    for (const effect of effects) {
      if (
        effect.kind === 'pr-watch' &&
        !NON_INSERTING_PR_WATCH_EFFECTS.has(effect.operation.kind)
      ) {
        this.prWatchEmpty = false
      }
    }
  }

  onSerialize(sessionId: string): void {
    if (sessionId === 'journal.connector-replies') {
      this.connectorRepliesEmpty = false
    }
  }

  invalidatePrWatch(): void {
    this.prWatchEmpty = false
  }
}

export function createEmptyJournalImportHeader(
  identity: AgentSessionJournalIdentity
): JournalDomainImportHeader {
  return {
    sessionId: identity.sessionId,
    workspaceId: identity.workspaceId,
    epoch: randomUUID(),
    head: {
      lastSequence: 0,
      highestFence: 0,
      contextBoundary: 0,
      lastActivityAt: 0,
      derivedTurnItemId: null,
      historyOrigin: null,
      queueFailureBoundary: 0,
      queuePauseMarks: { latestStop: null, resumedSequence: 0, reopenedSequence: 0 }
    }
  }
}

export async function readPendingOpenHeadCommit(
  readers: JournalSqlReaderPool,
  sessionId: string
): Promise<JournalWriterCommit> {
  const head = await readers.point({ sessionId, operation: { kind: 'metadata' } })
  if (head.kind !== 'metadata') {
    throw new Error('journal reader returned no opening head')
  }
  const { cursor, queueRevision, queueWaitingCount, physicalCursor: value } = head
  return {
    cursor,
    queueRevision,
    queueWaitingCount,
    value,
    inputChanged: false,
    items: [],
    keys: [],
    inputKeys: [],
    effects: []
  }
}
