import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  encodeAgentSessionRecord,
  type AgentSessionPastConversation
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { agentSessionLeaseFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { countIo, expectIoAtScale } from '../../../../shared/testing/operation-count.test-support'
import { historyRowsOfChatsNamed } from '../../../ai-vault/structured-sessions/structured-chat-name-search'
import { findResumeOwnership } from '../../../ai-vault/structured-sessions/structured-session-ownership'
import {
  initializeJournalDomainDatabase,
  openJournalDomainDatabase
} from '../../../native-chat/agent-session-journal/database/journal-domain-database'
import { applyJournalWriterStoreEffect } from '../../../native-chat/agent-session-journal/journal-writer-store-effect'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { DeletedChatConversation } from '../../../native-chat/chat-deletion/deleted-chats'
import { deleteOrcaChat } from '../../../native-chat/chat-deletion/orca-chat-delete'
import { AgentSessionConversationKeyIndexes } from './agent-session-conversation-key-index'
import { retainAgentSessionPastConversations } from './agent-session-past-conversations'
import {
  attachStoreHost,
  claudePast,
  deleteRuntime,
  releasedChat
} from './agent-session-past-conversations.test-fixture'
import { seedTestAgentSessionRecordStore } from './agent-session-record-store-persistence.test-fixture'
import { prepareAgentSessionStoreCachePatch } from './agent-session-store-cache'
import {
  getAgentSessionConversation,
  listAgentSessionConversations,
  type AgentSessionStoreState
} from './agent-session-store-state'

afterEach(() => setStructuredAgentSessionHost(null))

const pastIds = (count: number) =>
  claudePast(...Array.from({ length: count }, (_, i) => `past-${i}`))

/** A host over the real key index that counts every past id read. */
function countedHost(...chats: AgentSessionRecord[]) {
  let reads = 0
  const deleted: DeletedChatConversation[] = []
  const counted = ({ nativeId }: { nativeId: string }): AgentSessionPastConversation => ({
    provider: 'claude',
    get nativeId() {
      reads += 1
      return nativeId
    }
  })
  const saved: AgentSessionStoreState = {
    records: new Map(
      chats.map((chat) => [
        chat.sessionId,
        { ...chat, pastConversations: chat.pastConversations?.map(counted) }
      ])
    ),
    operations: new Map(),
    retiredClaimKeys: [],
    unreadableRecords: new Map(),
    sessionTabs: null
  }
  const indexes = new AgentSessionConversationKeyIndexes()
  type Keys = Parameters<typeof indexes.conversations>[1]
  attachStoreHost({
    hostId: 'local',
    getRecord: (id: string) => saved.records.get(id) ?? null,
    listRecords: () => [...saved.records.values()],
    getConversation: (id: string) => getAgentSessionConversation(saved, id),
    listConversations: () => listAgentSessionConversations(saved),
    conversationsKeyedBy: (keys: Keys, key: string) => indexes.conversations(saved, keys, key),
    conversationIdsKeyedBy: (keys: Keys, key: string) => indexes.get(saved, keys).sessionIds(key),
    forgetChat: async (chat: { conversations: () => readonly DeletedChatConversation[] }) => {
      deleted.push(...chat.conversations())
      return true
    }
  })
  const find = (sessionId: string) =>
    findResumeOwnership({ agent: 'claude', sessionId, filePath: `/c/${sessionId}.jsonl` })
  // The first lookup builds the index, which visits every past id.
  find('warm-up')
  return {
    saved,
    deleted,
    find,
    readsOf: async (work: () => unknown) => {
      const before = reads
      await work()
      return reads - before
    }
  }
}

describe('past conversation work contracts', () => {
  it('reads no past id to save a chat whose active conversation stays', () => {
    const chat = {
      ...releasedChat('chat-hot', 'claude', ['c-1']),
      get pastConversations(): AgentSessionPastConversation[] {
        throw new Error('read the past list')
      }
    }
    const [link] = chat.providerHandleChain
    for (const providerHandleChain of [
      chat.providerHandleChain,
      [{ ...link!, linkId: 'revised' }],
      [link!, { ...link!, linkId: 'resumed' }]
    ]) {
      const after = { ...releasedChat('chat-hot', 'claude', ['c-1']), providerHandleChain }
      expect(retainAgentSessionPastConversations(chat, after)).toBe(after)
    }
  })

  it('keeps the same past list object through a save that leaves it alone', () => {
    const chat = releasedChat('chat-saved', 'claude', ['c-1'], { pastConversations: pastIds(100) })
    const { saved } = countedHost(chat)
    const json = JSON.stringify(encodeAgentSessionRecord({ ...chat, updatedAt: 1 }))
    const { next, writes } = prepareAgentSessionStoreCachePatch(saved, [
      {
        records: { upsert: [[chat.sessionId, json]], remove: [] },
        pastConversations: [],
        operations: { upsert: [], remove: [] },
        retiredClaimKeys: null,
        sessionTabs: null
      }
    ])
    expect(writes?.records.upsert).toHaveLength(1)
    expect(next.records.get(chat.sessionId)?.pastConversations).toBe(
      saved.records.get(chat.sessionId)?.pastConversations
    )
  })

  it('renews a chat with 1,000 past conversations by the SQL, bytes and rows of one with 100', async () => {
    const lease = agentSessionLeaseFixture({
      sessionId: 'chat-held',
      runtimeFence: 2,
      provenHandleLinkId: 'link-chat-held-0'
    })
    const childProbe = { outcome: 'identity-matched', matchedOn: ['held-child'] } as const
    const renewal = { sessionId: 'chat-held', fence: 2, childProbe, now: 40_000 }
    const sizes: unknown[] = []
    const io = countIo()
    try {
      await expectIoAtScale(
        async (count) => {
          const dir = mkdtempSync(join(tmpdir(), 'orca-past-renew-'))
          const held = { lease, pastConversations: pastIds(count) }
          const records = [releasedChat('chat-held', 'claude', ['c-1'], held)]
          await seedTestAgentSessionRecordStore(dir, { records })
          const { db } = openJournalDomainDatabase(await initializeJournalDomainDatabase(dir))
          const changes = () => Number(db.prepare('SELECT total_changes() AS n').get()?.n)
          const before = changes()
          io.spy('sql', db, 'prepare', 'exec')
          return { dir, db, changed: () => changes() - before }
        },
        ({ db }) => {
          const command = { kind: 'renew', renewals: [renewal], leaseTtlMs: 9_000 } as const
          const mutation = { input: { kind: 'command', command } } as const
          const { writes, value } = applyJournalWriterStoreEffect(db, { kind: 'store', mutation })
          expect(writes.pastConversations).toEqual([])
          sizes.push(JSON.stringify({ writes, value }).length)
        },
        {
          n: 100,
          ceiling: { fs: 0, rpc: 0, sql: 3 },
          io,
          cleanup: ({ dir, db, changed }) => {
            expect(changed()).toBe(1)
            sizes.push(
              db.prepare('SELECT length(record_json) AS n FROM agent_session_records').get()?.n
            )
            db.close()
            rmSync(dir, { recursive: true, force: true })
          }
        }
      )
    } finally {
      io.restore()
    }
    expect(sizes.slice(2)).toEqual(sizes.slice(0, 2))
  })

  it.each([100, 10_000])(
    'resumes a row of a chat with %i past ids by index alone',
    async (count) => {
      const { find, readsOf } = countedHost(
        releasedChat('chat-long', 'claude', ['c-now'], { pastConversations: pastIds(count) })
      )
      expect(await readsOf(() => expect(find('past-50')?.role).toBe('past'))).toBe(0)
      expect(await readsOf(() => expect(find('c-now')?.role).toBe('head'))).toBe(0)
      expect(await readsOf(() => expect(find('absent')).toBeNull())).toBe(0)
    }
  )

  it.each([100, 10_000])('names a chat with %i past ids by reading at most one', async (count) => {
    const { readsOf } = countedHost(
      releasedChat('chat-active', 'claude', ['c-now'], {
        conversationName: 'Active',
        pastConversations: pastIds(count)
      }),
      releasedChat('chat-cleared', 'claude', [], {
        conversationName: 'Cleared',
        pastConversations: pastIds(count)
      })
    )
    expect(await readsOf(() => historyRowsOfChatsNamed('Active'))).toBe(0)
    expect(await readsOf(() => historyRowsOfChatsNamed('Cleared'))).toBe(1)
  })

  it.each([100, 1_000])(
    'deletes a chat sharing %i past ids by reading its own list once',
    async (count) => {
      const { deleted, readsOf } = countedHost(
        releasedChat('chat-leaving', 'codex', ['x-leaving'], { pastConversations: pastIds(count) }),
        releasedChat('chat-staying', 'codex', ['x-staying'], { pastConversations: pastIds(count) })
      )
      expect(await readsOf(() => deleteOrcaChat(deleteRuntime, 'chat-leaving'))).toBe(count)
      expect(deleted).toEqual([{ provider: 'codex', providerSessionId: 'x-leaving' }])
    }
  )
})
