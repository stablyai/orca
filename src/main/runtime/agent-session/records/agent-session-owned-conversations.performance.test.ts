// Perf contract (#76494): a write that leaves a record's provider identity untouched reads none of
// its links, no write's fs, RPC or SQL grows with displaced rows or tombstones, and resume lookups
// never decode an unrelated displaced account home.
import { afterEach, describe, expect, it } from 'vitest'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { countIo, expectIoAtScale } from '../../../../shared/testing/operation-count.test-support'
import { findResumeOwnership } from '../../../ai-vault/structured-sessions/structured-session-ownership'
import { runJournalTransaction } from '../../../native-chat/agent-session-journal/database/journal-database'
import {
  journalDeletedSession,
  writeDeletedChat
} from '../../../native-chat/agent-session-journal/journal-deleted-chats'
import { emptyJournalWriterStoreRows } from '../../../native-chat/agent-session-journal/journal-writer-store-mutation'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { DeletedChats } from '../../../native-chat/chat-deletion/deleted-chats'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { NodeSqliteStatement } from '../../../sqlite/node-sqlite-statement'
import SyncDatabase from '../../../sqlite/sync-database'
import { AgentSessionOwnedConversationsIndex } from './agent-session-owned-conversations-index'
import { deriveOwnedConversationsDelta } from './agent-session-owned-conversations-table'
import {
  acceptHandoff,
  applyStore,
  clearChat,
  forgetChat,
  forgetIdle,
  NOW,
  openOwnedTestDatabase,
  releasedChat,
  saveRecords,
  switchedChat
} from './agent-session-owned-conversations.test-fixture'
import type { AgentSessionStoreMutation } from './agent-session-store-mutation'
import type { AgentSessionStoreState } from './agent-session-store-state'

const cleanup: (() => void)[] = []
afterEach(() => {
  setStructuredAgentSessionHost(null)
  cleanup.splice(0).forEach((fn) => fn())
})

const ids = (size: number) => Array.from({ length: size }, (_, i) => `native-${i}`)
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

describe('displaced conversation ownership cost', () => {
  it('reads no links for an unchanged chain at N and 10N, and a lost chain once', () => {
    const at = (r: AgentSessionRecord): AgentSessionStoreState => ({
      records: new Map([[r.sessionId, r]]),
      operations: new Map(),
      unreadableRecords: new Map(),
      retiredClaimKeys: [],
      sessionTabs: null
    })
    for (const size of [300, 3_000]) {
      let linkReads = 0
      const record = releasedChat('chat-live', 'claude', ids(size))
      const chain = new Proxy(record.providerHandleChain, {
        get: (target, key, receiver) => {
          linkReads += Number(/^\d+$/.test(String(key)))
          return Reflect.get(target, key, receiver)
        }
      })
      const before = { ...record, providerHandleChain: chain }
      const derive = (after: AgentSessionRecord) => {
        linkReads = 0
        const writes = emptyJournalWriterStoreRows()
        writes.records.upsert.push([after.sessionId, '{}'])
        const delta = deriveOwnedConversationsDelta(renew, at(before), at(after), writes, null)
        return [linkReads, delta?.upsert.length ?? 0]
      }
      const renewed = derive({ ...before, lease: { ...before.lease, runtimeFence: 3 } })
      const lost = derive({ ...before, providerHandleChain: [] })
      expect([...renewed, ...lost], `at ${size}`).toEqual([0, 0, size, size])
    }
  })

  it.each([300, 3_000])('touches no displaced row on a repeated clear after %i rows', (size) => {
    const { db, close } = openOwnedTestDatabase()
    cleanup.push(close)
    saveRecords(db, [releasedChat('chat-live', 'claude', ['head'])])
    const rows = ids(size).map((nativeId) => ({
      provider: 'codex',
      nativeId,
      sessionId: 'chat-live'
    }))
    const own = db.prepare('INSERT INTO agent_session_owned_conversations VALUES (?, ?, ?)')
    runJournalTransaction(db, () =>
      rows.forEach((row) => own.run(row.provider, row.nativeId, row.sessionId))
    )
    db.exec('CREATE TEMP TABLE touched (n)')
    for (const change of ['INSERT', 'UPDATE', 'DELETE']) {
      db.exec(`CREATE TEMP TRIGGER touched_${change} AFTER ${change}
        ON main.agent_session_owned_conversations BEGIN INSERT INTO touched VALUES (1); END`)
    }
    const index = new AgentSessionOwnedConversationsIndex(rows, {
      records: new Map(),
      unreadableRecords: new Map()
    })
    const touched = ['op-1', 'op-2'].map((operationId) => {
      const held = index.forOwner('chat-live').length
      index.applyResults([applyStore(db, clearChat('chat-live', operationId))])
      const count = Number(db.prepare('SELECT count(*) AS n FROM touched').get()?.n)
      db.exec('DELETE FROM touched')
      return [held, count]
    })
    expect(touched).toEqual([
      [size, size],
      [0, 0]
    ])
  })

  it.each([300, 3_000, 30_000])('matches only the resumed displaced row with %i rows', (size) => {
    const view = agentSessionConversationView(releasedChat('chat-live', 'codex', ['codex-head']))
    const index = new AgentSessionOwnedConversationsIndex(
      ids(size).map((nativeId) => ({ provider: 'claude', nativeId, sessionId: 'chat-live' })),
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
    const misses = [
      { agent: 'opencode', sessionId: 'native-7', filePath: '/s/native-7.json' },
      { agent: 'claude', sessionId: 'unrelated', filePath: '' },
      { agent: 'claude', sessionId: 'unrelated', filePath: '/p/unrelated.jsonl' }
    ] as const
    expect(misses.map(findResumeOwnership)).toEqual([null, null, null])
    expect(
      findResumeOwnership({ agent: 'claude', sessionId: 'native-7', filePath: '' })
    ).toMatchObject({ sessionId: 'chat-live', providerSessionId: 'native-7', displaced: true })
  })

  it('runs the same fs, RPC and SQL per write at N and 10N displaced rows and tombstones', async () => {
    const io = countIo()
    cleanup.push(io.restore)
    io.spy('rpc', RpcDispatcher.prototype, 'dispatch')
    io.spy('sql', NodeSqliteStatement.prototype, 'run', 'get', 'all', 'iterate')
    io.spy('sql', SyncDatabase.prototype, 'exec')
    // Ten handoff links each, owned by the chat itself or by a chat idle cleanup already forgot.
    const chats = [
      ['chat-same', 'chat-same'],
      ['chat-stale-1', 'forgotten-1'],
      ['chat-stale-2', 'forgotten-2']
    ].map(([sessionId, owner]) => {
      const links = ids(10).map((id) => `${sessionId}-${id}`)
      return { record: switchedChat(sessionId, links), links, owner }
    })
    const idle = releasedChat('chat-idle', 'claude', ['idle-1'])
    const deleted = ids(10).map((_, i) => releasedChat(`chat-deleted-${i}`, 'claude', []))
    await expectIoAtScale(
      (size) => {
        const opened = openOwnedTestDatabase()
        const reads = { rows: 0 }
        // A one-argument json_valid replaces SQLite's, counting each row a tombstone read evaluates.
        opened.db.function('json_valid', (_value) => ((reads.rows += 1), 1))
        const own = opened.db.prepare(
          'INSERT INTO agent_session_owned_conversations VALUES (?, ?, ?)'
        )
        runJournalTransaction(opened.db, () => {
          ids(size).forEach((id, i) => {
            writeDeletedChat(opened.db, { chatId: id, sessionIds: [id], conversations: [] })
            own.run('claude', id, `old-chat-${i}`)
          })
          for (const { links, owner } of chats) {
            links.forEach((id) => own.run('claude', id, owner))
          }
          saveRecords(opened.db, [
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
            releasedChat('chat-gone', 'claude', ['gone-1']),
            idle,
            ...chats.map((chat) => chat.record),
            ...deleted
          ])
        })
        journalDeletedSession(opened.db, 'warm')
        reads.rows = 0
        return { ...opened, reads }
      },
      ({ db, reads }, size) => {
        for (const input of [
          renew,
          renew,
          clearChat('chat-cleared', 'op-1'),
          clearChat('chat-cleared', 'op-2'),
          forgetIdle(idle),
          forgetChat('chat-gone', undefined, [{ provider: 'claude', providerSessionId: 'gone-1' }])
        ]) {
          applyStore(db, input)
        }
        const handedOff = chats.map(
          ({ record }) =>
            applyStore(db, forgetIdle(record)).ownedConversations?.upsertOverAbsent.length
        )
        // Explicit deletes alternate with handoffs from forgotten and from just-deleted owners.
        const applied = [0, 0]
        for (const { sessionId } of deleted) {
          applyStore(db, forgetChat(sessionId))
          applied[0] += acceptHandoff(db, `displaced-${sessionId}`, `forgotten-${sessionId}`)
          applied[1] += acceptHandoff(db, `deleted-${sessionId}`, sessionId)
        }
        expect([...handedOff, ...applied, reads.rows], `at ${size}`).toEqual([0, 10, 10, 10, 0, 60])
      },
      { n: 300, ceiling: { fs: 0, rpc: 0, sql: 467 }, io, cleanup: (opened) => opened.close() }
    )
  })
})
