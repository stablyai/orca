// Keeps a confirmed provider operation retryable after the journal commits chat deletion.
import { expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { encodeAgentSessionRecord } from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { DeletedChats } from '../chat-deletion/deleted-chats'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import { readDeletedChats, writeDeletedChat } from './maintenance/journal-deleted-chats'
import { migrateJournalDomainSchema } from './database/journal-domain-schema'
import { applyJournalWriterEffect } from './journal-writer-effects'

it('restores the confirmed history action by lineage member after committing deletion', () => {
  const database = new SyncDatabase(':memory:')
  try {
    migrateJournalDomainSchema(database)
    for (const sessionId of ['root-chat', 'after-clear']) {
      const record = agentSessionRecordFixture({
        sessionId,
        createdAt: 5_000,
        updatedAt: 5_000,
        location: { workspaceId: 'repo::/workspaces/repo', workspaceKind: 'git-worktree' }
      })
      database
        .prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)')
        .run(sessionId, JSON.stringify(encodeAgentSessionRecord(record)))
    }
    writeDeletedChat(database, {
      chatId: 'old-chat',
      sessionIds: ['old-chat'],
      conversations: []
    })

    database.exec('BEGIN IMMEDIATE')
    const result = applyJournalWriterEffect(database, '/state', {
      kind: 'store',
      mutation: {
        input: {
          kind: 'command',
          command: {
            kind: 'forget-chat',
            chatId: 'root-chat',
            sessionIds: ['root-chat', 'after-clear'],
            conversations: [{ provider: 'codex', providerSessionId: 'agent-thread' }],
            providerAction: 'archive',
            legacyTabIds: []
          }
        }
      }
    })
    database.exec('COMMIT')

    expect(result).toMatchObject({ value: true })
    expect(database.prepare('SELECT session_id FROM agent_session_records').all()).toEqual([])
    const expected = {
      chatId: 'root-chat',
      sessionIds: ['root-chat', 'after-clear'],
      conversations: [{ provider: 'codex', providerSessionId: 'agent-thread' }],
      providerAction: 'archive'
    }
    const rows = readDeletedChats(database)
    expect(rows).toContainEqual(expected)

    const restored = new DeletedChats(rows)
    expect(restored.providerHistoryForSession('after-clear')).toEqual(expected)
    expect(restored.hasSession('old-chat')).toBe(true)
    expect(restored.providerHistoryForSession('old-chat')).toBeUndefined()
  } finally {
    database.close()
  }
})
