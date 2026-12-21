// Perf contract (#76494): a write that leaves a record's provider identity untouched (lease
// renewal, operation-only receipt) reads none of its links and adds no SQL however many displaced
// rows exist, resume lookups never decode an unrelated displaced account home, and idle cleanup of
// a handoff reads no deletion tombstone per link, and an explicit delete never makes the writer
// reread every tombstone.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { countIo } from '../../../../shared/testing/operation-count.test-support'
import { findResumeOwnership } from '../../../ai-vault/structured-sessions/structured-session-ownership'
import { openJournalDomainDatabase } from '../../../native-chat/agent-session-journal/database/journal-domain-database'
import { runJournalTransaction } from '../../../native-chat/agent-session-journal/database/journal-database'
import { applyJournalWriterStoreEffect } from '../../../native-chat/agent-session-journal/journal-writer-store-effect'
import {
  journalDeletedSession,
  writeDeletedChat
} from '../../../native-chat/agent-session-journal/journal-deleted-chats'
import { emptyJournalWriterStoreRows } from '../../../native-chat/agent-session-journal/journal-writer-store-mutation'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { DeletedChats } from '../../../native-chat/chat-deletion/deleted-chats'
import { encodePersistedAgentSessionProviderHandleChain } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { NodeSqliteStatement } from '../../../sqlite/node-sqlite-statement'
import SyncDatabase from '../../../sqlite/sync-database'
import { AgentSessionOwnedConversationsIndex } from './agent-session-owned-conversations-index'
import {
  deriveOwnedConversationsDelta,
  writeAgentSessionOwnedConversations
} from './agent-session-owned-conversations-table'
import {
  HOMES,
  NOW,
  ownedLinks,
  releasedChat
} from './agent-session-owned-conversations.test-fixture'
import { storedTestAgentSessionRecord } from './agent-session-record-store-persistence.test-fixture'
import type { AgentSessionStoreMutation } from './agent-session-store-mutation'
import type { AgentSessionStoreState } from './agent-session-store-state'

const cleanup: (() => void)[] = []
afterEach(() => {
  setStructuredAgentSessionHost(null)
  cleanup.splice(0).forEach((fn) => fn())
})

const ids = (size: number) => Array.from({ length: size }, (_, i) => `native-${i}`)
const state = (record: AgentSessionRecord): AgentSessionStoreState => ({
  records: new Map([[record.sessionId, record]]),
  operations: new Map(),
  unreadableRecords: new Map(),
  retiredClaimKeys: [],
  sessionTabs: null
})
const renew: AgentSessionStoreMutation = {
  kind: 'command',
  command: {
    kind: 'renew',
    renewals: [
      {
        sessionId: 'chat-live',
        fence: 2,
        childProbe: { outcome: 'identity-matched', matchedOn: ['spawn-token'] },
        now: NOW
      }
    ],
    leaseTtlMs: 30_000
  }
}
const clear = (sessionId: string, operationId: string): AgentSessionStoreMutation => ({
  kind: 'clear',
  clear: {
    sessionId,
    fence: 2,
    command: {
      command: 'clear',
      phase: 'committed',
      state: 'completed',
      callerKey: 'c',
      operationId
    },
    now: NOW
  },
  operation: { callerKey: 'c', operationId }
})

describe('displaced conversation ownership cost', () => {
  it('reads no links for an unchanged chain at N and 10N, and a clear reads its chain once', () => {
    for (const size of [300, 3_000]) {
      let linkReads = 0
      const record = releasedChat('chat-live', 'claude', ids(size))
      const chain = new Proxy(record.providerHandleChain, {
        get: (target, key, receiver) => {
          linkReads += typeof key === 'string' && /^\d+$/.test(key) ? 1 : 0
          return Reflect.get(target, key, receiver)
        }
      })
      const before = { ...record, providerHandleChain: chain }
      const derive = (after: AgentSessionRecord) => {
        linkReads = 0
        const writes = emptyJournalWriterStoreRows()
        writes.records.upsert.push([after.sessionId, '{}'])
        const delta = deriveOwnedConversationsDelta(
          renew,
          state(before),
          state(after),
          writes,
          null
        )
        return [linkReads, delta?.upsert.length ?? 0]
      }
      const renewed = { ...before, lease: { ...before.lease, runtimeFence: 3 } }
      expect([derive(renewed), derive(renewed), derive(renewed)], `at ${size}`).toEqual([
        [0, 0],
        [0, 0],
        [0, 0]
      ])
      expect(derive({ ...before, providerHandleChain: [] }), `at ${size}`).toEqual([size, size])
    }
  })

  it('runs the same SQL per write at N and 10N displaced rows', () => {
    const io = countIo()
    cleanup.push(io.restore)
    io.spy('sql', NodeSqliteStatement.prototype, 'run', 'get', 'all', 'iterate')
    io.spy('sql', SyncDatabase.prototype, 'exec')
    for (const size of [300, 3_000]) {
      const dir = mkdtempSync(join(tmpdir(), 'orca-owned-perf-'))
      cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
      const { db } = openJournalDomainDatabase(join(dir, 'domain.db'))
      cleanup.push(() => db.close())
      const location = releasedChat('chat-idle', 'claude', []).location
      runJournalTransaction(db, () => {
        const insert = db.prepare(
          'INSERT INTO agent_session_owned_conversations VALUES (?, ?, ?, ?)'
        )
        ids(size).forEach((id, i) =>
          insert.run('claude', id, `old-chat-${i}`, JSON.stringify(HOMES.claude))
        )
        const save = db.prepare(
          'INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)'
        )
        for (const record of [
          agentSessionRecordFixture(
            agentSessionLeaseFixture({
              sessionId: 'chat-live',
              claimStatus: 'live',
              provenHandleLinkId: 'link-1',
              runtimeFence: 2,
              unreconciled: false
            })
          ),
          releasedChat('chat-cleared', 'claude', ['clear-1']),
          releasedChat('chat-idle', 'claude', ['idle-1']),
          releasedChat('chat-deleted', 'claude', ['deleted-1'])
        ]) {
          save.run(record.sessionId, JSON.stringify(storedTestAgentSessionRecord(record)))
        }
      })
      const sql = (input: AgentSessionStoreMutation) => {
        const start = io.read()
        runJournalTransaction(db, () =>
          applyJournalWriterStoreEffect(db, { kind: 'store', mutation: { input } })
        )
        return io.delta(start).sql
      }
      expect(
        [
          sql(renew),
          sql(renew),
          sql(clear('chat-cleared', 'op-1')),
          sql(clear('chat-cleared', 'op-2')),
          sql({
            kind: 'command',
            command: {
              kind: 'forget-idle',
              sessionId: 'chat-idle',
              location,
              idleBefore: NOW,
              legacyTabIds: [],
              tabless: true
            }
          }),
          sql({
            kind: 'command',
            command: {
              kind: 'forget-chat',
              chatId: 'chat-deleted',
              sessionIds: ['chat-deleted'],
              conversations: [{ provider: 'claude', providerSessionId: 'deleted-1' }],
              legacyTabIds: []
            }
          })
        ],
        `at ${size}`
      ).toEqual([4, 4, 6, 5, 21, 20])
    }
  })

  it.each([300, 3_000, 30_000])(
    'decodes no unrelated displaced home on resume with %i rows',
    (size) => {
      const view = agentSessionConversationView(releasedChat('chat-live', 'codex', ['codex-head']))
      const index = new AgentSessionOwnedConversationsIndex(
        ids(size).map((nativeId) => ({
          provider: 'claude',
          nativeId,
          sessionId: 'chat-live',
          accountHomeJson: JSON.stringify(HOMES.claude)
        })),
        { records: new Map(), unreadableRecords: new Map() }
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resume lookups read only these store members.
      const store = {
        listConversations: () => [view],
        getConversation: (id: string) => (id === 'chat-live' ? view : null),
        deletedChats: new DeletedChats(),
        findOwnedConversations: (provider: string, id: string) => index.findExact(provider, id),
        listOwnedConversationsForSession: (id: string) => index.forOwner(id)
      } as never
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these lookups read only the host's store.
      setStructuredAgentSessionHost({ deps: { store } } as never)
      const decoded = () =>
        index.forOwner('chat-live').filter((entry) => entry.parsedAccountHome !== undefined).length
      expect(
        findResumeOwnership({
          agent: 'opencode',
          sessionId: 'native-7',
          filePath: '/s/native-7.json'
        })
      ).toBeNull()
      expect(
        findResumeOwnership({ agent: 'claude', sessionId: 'unrelated', filePath: '' })
      ).toBeNull()
      expect(
        findResumeOwnership({
          agent: 'claude',
          sessionId: 'unrelated',
          filePath: '/p/unrelated.jsonl'
        })
      ).toBeNull()
      expect(decoded()).toBe(0)
      expect(
        findResumeOwnership({ agent: 'claude', sessionId: 'native-7', filePath: '' })?.key.home
      ).toEqual(HOMES.claude)
      expect(decoded()).toBe(1)
    }
  )

  it('reads tombstones at most once however many handoff links idle cleanup releases', () => {
    const io = countIo()
    cleanup.push(io.restore)
    io.spy('sql', NodeSqliteStatement.prototype, 'run', 'get', 'all', 'iterate')
    for (const size of [300, 3_000]) {
      const dir = mkdtempSync(join(tmpdir(), 'orca-owned-perf-'))
      cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
      const { db } = openJournalDomainDatabase(join(dir, 'domain.db'))
      cleanup.push(() => db.close())
      let tombstoneReads = 0
      db.function('json_valid', (value) => {
        tombstoneReads += 1
        try {
          JSON.parse(String(value))
          return 1
        } catch {
          return 0
        }
      })
      const save = db.prepare(
        'INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)'
      )
      const own = db.prepare('INSERT INTO agent_session_owned_conversations VALUES (?, ?, ?, ?)')
      runJournalTransaction(db, () => {
        for (let i = 0; i < size; i += 1) {
          writeDeletedChat(db, {
            chatId: `gone-${i}`,
            sessionIds: [`gone-${i}`],
            conversations: []
          })
        }
      })
      journalDeletedSession(db, 'warm')
      // Ten handoff links each, owned by the chat itself or by a chat idle cleanup already forgot.
      const forget = (sessionId: string, owner: string) => {
        const links = ids(10).map((id) => `${sessionId}-${id}`)
        const record = releasedChat(sessionId, 'codex', [], {
          providerContextBoundary: { operationId: 'sw', afterFence: 2, clearedAt: NOW - 10_000 },
          providerHandoff: {
            fromProvider: 'claude',
            toProvider: 'codex',
            switchedAt: NOW - 10_000,
            previousHandleChain: encodePersistedAgentSessionProviderHandleChain(
              ownedLinks('claude', links, 'prev')
            ),
            previousAccountHome: HOMES.claude,
            switchBoundaryOperationId: 'sw',
            contextRequired: true
          }
        })
        runJournalTransaction(db, () => {
          save.run(sessionId, JSON.stringify(storedTestAgentSessionRecord(record)))
          links.forEach((id) => own.run('claude', id, owner, JSON.stringify(HOMES.claude)))
        })
        tombstoneReads = 0
        const start = io.read()
        const result = runJournalTransaction(db, () =>
          applyJournalWriterStoreEffect(db, {
            kind: 'store',
            mutation: {
              input: {
                kind: 'command',
                command: {
                  kind: 'forget-idle',
                  sessionId,
                  location: record.location,
                  idleBefore: NOW,
                  legacyTabIds: [],
                  tabless: true
                }
              }
            }
          })
        )
        return [
          result.ownedConversations?.upsertOverAbsent.length,
          tombstoneReads,
          io.delta(start).sql
        ]
      }
      expect(
        [
          forget('chat-same', 'chat-same'),
          forget('chat-stale-1', 'forgotten-1'),
          forget('chat-stale-2', 'forgotten-2')
        ],
        `at ${size}`
      ).toEqual([
        [0, 2, 28],
        [10, 2, 39],
        [10, 2, 39]
      ])
    }
  })

  it('reads no tombstone rows when explicit deletes alternate with different-owner handoffs', () => {
    for (const size of [300, 3_000]) {
      const dir = mkdtempSync(join(tmpdir(), 'orca-owned-perf-'))
      cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
      const { db } = openJournalDomainDatabase(join(dir, 'domain.db'))
      cleanup.push(() => db.close())
      const save = db.prepare(
        'INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)'
      )
      const tombstone = db.prepare('INSERT INTO agent_session_store_meta VALUES (?, ?)')
      runJournalTransaction(db, () => {
        for (let i = 0; i < size; i += 1) {
          const chat = { chatId: `gone-${i}`, sessionIds: [`gone-${i}`], conversations: [] }
          tombstone.run(`chat.deleted:gone-${i}`, JSON.stringify(chat))
        }
        for (let i = 0; i < 10; i += 1) {
          const record = releasedChat(`chat-deleted-${i}`, 'claude', [])
          save.run(record.sessionId, JSON.stringify(storedTestAgentSessionRecord(record)))
        }
      })
      const own = db.prepare('INSERT INTO agent_session_owned_conversations VALUES (?, ?, ?, NULL)')
      const handoff = (nativeId: string, prior: string) =>
        runJournalTransaction(db, () => {
          own.run('claude', nativeId, prior)
          return writeAgentSessionOwnedConversations(db, {
            upsert: [],
            upsertOverAbsent: [
              { provider: 'claude', nativeId, sessionId: 'new-owner', accountHomeJson: null }
            ],
            removeBySessionIds: []
          }).upsertOverAbsent.length
        })
      handoff('warm', 'forgotten-warm')
      let rowsRead = 0
      const all = NodeSqliteStatement.prototype.all
      const spy = vi.spyOn(NodeSqliteStatement.prototype, 'all')
      cleanup.push(() => spy.mockRestore())
      spy.mockImplementation(function (this: NodeSqliteStatement, ...args) {
        const rows = all.apply(this, args)
        rowsRead += rows.length
        return rows
      })
      const applied = [0, 0]
      for (let i = 0; i < 10; i += 1) {
        const sessionId = `chat-deleted-${i}`
        runJournalTransaction(db, () =>
          applyJournalWriterStoreEffect(db, {
            kind: 'store',
            mutation: {
              input: {
                kind: 'command',
                command: {
                  kind: 'forget-chat',
                  chatId: sessionId,
                  sessionIds: [sessionId],
                  conversations: [],
                  legacyTabIds: []
                }
              }
            }
          })
        )
        applied[0] += handoff(`displaced-${i}`, `forgotten-${i}`)
        applied[1] += handoff(`deleted-${i}`, sessionId)
      }
      spy.mockRestore()
      expect([rowsRead, ...applied], `at ${size}`).toEqual([10, 10, 0])
    }
  })
})
