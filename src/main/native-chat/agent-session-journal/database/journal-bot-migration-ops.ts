// Extracted journal database and store transaction operations for bot computer moves.

import type { JournalSqlActivity } from '../journal-sql-activity'
import type { JournalSqlOwner } from '../journal-sql-owner'
import type { JournalSqlReaderPool } from '../journal-sql-reader-pool'
import { assertJournalChatReadable } from '../replay/journal-open-failure'
import type { JournalBotMigrationImportInput } from '../journal-bot-migration-codec'
import type { AgentSessionStoreRowWrites } from '../journal-writer-store-row-changes'
import type { AgentSessionStoreState } from '../../../runtime/agent-session/records/agent-session-store-state'
import {
  adoptAgentSessionStoreCachePatch,
  prepareAgentSessionStoreCachePatch
} from '../../../runtime/agent-session/records/agent-session-store-cache'

export function createJournalBotMigrationOps(
  writer: Pick<JournalSqlOwner, 'maintain'>,
  readers: JournalSqlReaderPool,
  ensureSessionEpoch: (sessionId: string) => Promise<string | null>,
  activity: JournalSqlActivity,
  assertOpen: () => void,
  readOnly: boolean
) {
  return {
    async export(sessionIds: readonly string[], sourceAttachmentRoot: string) {
      assertOpen()
      for (const sessionId of sessionIds) {
        await ensureSessionEpoch(sessionId)
      }
      const result = await readers.database({
        kind: 'bot-migration-export',
        sessionIds,
        sourceAttachmentRoot
      })
      if (result.kind !== 'bot-migration-export') {
        throw new Error('journal reader returned no bot migration bundle')
      }
      return result.bundle
    },

    async checkCollisions(sessionIds: readonly string[]): Promise<string[]> {
      assertOpen()
      const result = await readers.database({ kind: 'bot-migration-collisions', sessionIds })
      if (result.kind !== 'bot-migration-collisions') {
        throw new Error('journal reader returned no bot migration collisions')
      }
      return result.collidingChatIds
    },

    async import(input: JournalBotMigrationImportInput) {
      assertOpen()
      assertJournalChatReadable(readOnly)
      const release = activity.hold()
      try {
        const result = await writer.maintain({ kind: 'bot-migration-import', ...input })
        if (
          !result ||
          typeof result !== 'object' ||
          !('kind' in result) ||
          result.kind !== 'bot-migration-import'
        ) {
          throw new Error('journal writer returned no bot migration import result')
        }
        return result
      } finally {
        release()
      }
    }
  }
}

export function createStoreBotMigrationOps(tx: {
  enqueue: <T>(work: () => Promise<T>) => Promise<T>
  readOnly: boolean
  state: AgentSessionStoreState
  journalDatabase: {
    maintenance: { botMigration: ReturnType<typeof createJournalBotMigrationOps> }
  }
  publish: (
    draft: AgentSessionStoreState,
    published: AgentSessionStoreState,
    writes: AgentSessionStoreRowWrites | null,
    adopt?: () => void
  ) => void
}) {
  return {
    export: (sessionIds: readonly string[], sourceAttachmentRoot: string) =>
      tx.enqueue(() =>
        tx.journalDatabase.maintenance.botMigration.export(sessionIds, sourceAttachmentRoot)
      ),
    checkCollisions: (sessionIds: readonly string[]) =>
      tx.journalDatabase.maintenance.botMigration.checkCollisions(sessionIds),
    import: (input: JournalBotMigrationImportInput) =>
      tx.enqueue(async () => {
        assertJournalChatReadable(tx.readOnly)
        const result = await tx.journalDatabase.maintenance.botMigration.import(input)
        const published = tx.state
        const patch = prepareAgentSessionStoreCachePatch(published, [result.writes])
        tx.publish(patch.next, patch.before, patch.writes, () => {
          if (patch.writes) {
            adoptAgentSessionStoreCachePatch(published, patch.next, patch.writes)
          }
        })
        return result
      })
  }
}
