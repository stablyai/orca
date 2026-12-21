import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../../../native-chat/agent-session-journal/database/journal-domain-schema-001'
import { openJournalDomainDatabase } from '../../../native-chat/agent-session-journal/database/journal-domain-database'
import { runJournalTransaction } from '../../../native-chat/agent-session-journal/database/journal-database'
import { applyJournalWriterStoreEffect } from '../../../native-chat/agent-session-journal/journal-writer-store-effect'
import { discardForgottenJournalChatPage } from '../../../native-chat/agent-session-journal/journal-forgotten-chats'
import { encodeAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import {
  claudeProviderHandle,
  codexProviderHandle
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  encodePersistedAgentSessionProviderHandleChain,
  type AgentSessionProviderHandleLink
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { buildProviderSwitchHandoff } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff'
import {
  closeTestAgentSessionDatabase,
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore
} from './agent-session-record-store-test-harness'
import {
  seedTestAgentSessionRecordStore,
  withTestAgentSessionDatabase
} from './agent-session-record-store-persistence.test-fixture'
import { readAgentSessionOwnedConversations } from './agent-session-owned-conversations-table'
import type { AgentSessionConversationClear } from './agent-session-conversation-command-record'
import type { AgentSessionStoreMutation } from './agent-session-store-mutation'

const NOW = 1_800_000_000_000
const CLAUDE_HOME = { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude-work' } as const
const CODEX_HOME = { variable: 'CODEX_HOME', path: '/home/dev/.codex-work' } as const
const PI_HOME = { variable: 'PI_CODING_AGENT_DIR', path: '/home/dev/.pi' } as const

const cleanup: (() => void)[] = []
afterEach(async () => {
  await closeTestAgentSessionRecordStores()
  for (const fn of cleanup.splice(0).toReversed()) {
    fn()
  }
})

const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-owned-conv-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function releasedRecord(
  sessionId: string,
  provider: string,
  nativeIds: string[],
  overrides: Partial<AgentSessionRecord> = {}
): AgentSessionRecord {
  const lease = agentSessionLeaseFixture({
    sessionId,
    claimStatus: 'released',
    ownerProcess: null,
    reservedSpawnToken: null,
    provenHandleLinkId: null,
    runtimeFence: 2,
    unreconciled: false
  })
  const makeHandle = (id: string) =>
    provider === 'claude'
      ? claudeProviderHandle(id, null)
      : provider === 'codex'
        ? codexProviderHandle(id)
        : ({
            transport: provider === 'pi' ? 'jsonl-rpc' : 'acp',
            agent: provider,
            nativeId: id
          } as const)
  const providerHandleChain: AgentSessionProviderHandleLink[] = nativeIds.map((id, i) => ({
    linkId: `${sessionId}-l${i}`,
    handle: makeHandle(id),
    origin: i === 0 ? 'created' : 'resumed',
    mintedAtFence: i + 1,
    observedAt: NOW - 1000
  }))
  return {
    ...agentSessionRecordFixture(lease),
    sessionId,
    provider,
    accountHome: provider === 'claude' ? CLAUDE_HOME : provider === 'pi' ? PI_HOME : CODEX_HOME,
    providerHandleChain,
    lease,
    createdAt: NOW - 100_000,
    updatedAt: NOW - 50_000,
    ...overrides
  }
}

const insertRecord = (db: Database.Database, record: AgentSessionRecord) =>
  db
    .prepare('INSERT OR REPLACE INTO agent_session_records (session_id, record_json) VALUES (?, ?)')
    .run(record.sessionId, JSON.stringify(encodeAgentSessionRecord(record)))

const clearPayload = (
  sessionId: string,
  fence: number,
  operationId: string
): AgentSessionConversationClear => ({
  sessionId,
  fence,
  command: {
    command: 'clear',
    phase: 'committed',
    state: 'completed',
    callerKey: 'c1',
    operationId
  },
  now: NOW
})

const clearMutation = (
  sessionId: string,
  fence: number,
  operationId: string
): AgentSessionStoreMutation => ({
  kind: 'clear',
  clear: clearPayload(sessionId, fence, operationId),
  operation: { callerKey: 'c1', operationId }
})

describe('agent_session_owned_conversations persistence & lifecycle', () => {
  it('captures clear twice, switch & restore, accepted switch, portable vs native rewind, Pi, same ID across providers, refusal/rollback, and survives restart', async () => {
    const dir = tempDir()
    const piRowId = '019fd532-7c11-7a90-b6de-4e1a2c3d5f99'
    const piPath = `/home/dev/.pi/agent/sessions/2026-08-11T00-00-00-000Z_${piRowId}.jsonl`
    const sharedId = 'shared-native-id-1'

    await seedTestAgentSessionRecordStore(dir, {
      records: [
        releasedRecord('chat-clear', 'claude', ['claude-1', 'claude-1']),
        releasedRecord('chat-switch', 'claude', ['claude-sw-1']),
        releasedRecord('chat-rewind', 'codex', ['codex-rw-1']),
        releasedRecord('chat-pi-1', 'pi', [piPath]),
        releasedRecord('chat-same-claude', 'claude', [sharedId]),
        releasedRecord('chat-same-codex', 'codex', [sharedId])
      ]
    })

    const store = await openTestAgentSessionRecordStore(dir)
    const runClear = (s: typeof store, id: string, fence: number, op: string) =>
      s.commitOperationReceipt(
        s.conversationReceipts.clear(() => clearPayload(id, fence, op), {
          callerKey: 'c1',
          operationId: op
        })
      )

    await runClear(store, 'chat-clear', 2, 'op-clear-1')
    expect(store.findOwnedConversations('claude', 'claude-1')).toMatchObject([
      { provider: 'claude', nativeId: 'claude-1', sessionId: 'chat-clear' }
    ])
    await runClear(store, 'chat-clear', 2, 'op-clear-2')
    expect(store.listOwnedConversationsForSession('chat-clear')).toHaveLength(1)

    const switchToCodex = (opId: string, now: number) =>
      store.updateRecord('chat-switch', {
        kind: 'commit-provider-switch',
        commit: {
          provider: 'codex',
          accountHome: CODEX_HOME,
          handoff: buildProviderSwitchHandoff({
            record: store.getRecord('chat-switch')!,
            previousHandoff: undefined,
            fromProvider: 'claude',
            targetProvider: 'codex',
            switchBoundaryOperationId: opId,
            now
          }),
          switchBoundaryOperationId: opId,
          now
        }
      })
    await switchToCodex('sw-op-1', NOW)
    expect(store.findOwnedConversations('claude', 'claude-sw-1')[0]?.accountHomeJson).toBe(
      JSON.stringify(CLAUDE_HOME)
    )
    await store.updateRecord('chat-switch', {
      kind: 'commit-provider-switch',
      commit: { provider: 'claude', accountHome: CLAUDE_HOME, restorePrevious: true, now: NOW + 1 }
    })
    expect(store.getRecord('chat-switch')!.providerHandleChain).toHaveLength(1)
    await switchToCodex('sw-op-2', NOW + 2)
    await store.updateRecord('chat-switch', { kind: 'clear-provider-handoff', now: NOW + 3 })
    expect(store.getRecord('chat-switch')!.providerHandoff).toBeUndefined()

    const setRewind = async (
      s: typeof store,
      rewind: NonNullable<AgentSessionRecord['rewind']>
    ) => {
      await withTestAgentSessionDatabase(dir, (db) => {
        db.prepare(
          `INSERT OR REPLACE INTO journal_chat_state (session_id, workspace_id, epoch, last_sequence, last_activity_at)
           VALUES (?, 'workspace-1', 'epoch-1', 5, ?)`
        ).run('chat-rewind', NOW)
        insertRecord(db, { ...s.getRecord('chat-rewind')!, rewind })
      })
      await closeTestAgentSessionDatabase(dir)
      const next = await openTestAgentSessionRecordStore(dir)
      await next.commitOperationReceipt(
        next.conversationReceipts.rewind('chat-rewind', 2, next.getRecord('chat-rewind')!.rewind!)
      )
      return next
    }
    const store2 = await setRewind(store, {
      callerKey: 'c',
      operationId: 'rw-native',
      itemId: 'i1',
      phase: 'provider-succeeded',
      expectedEpoch: 'epoch-1',
      providerFork: {
        materialized: true,
        sourceSessionId: 'codex-rw-1',
        replacesSessionId: 'codex-rw-1',
        sessionId: 'codex-rw-2'
      }
    })
    expect(store2.listOwnedConversationsForSession('chat-rewind')).toHaveLength(0)
    const store3 = await setRewind(store2, {
      callerKey: 'c',
      operationId: 'rw-portable',
      itemId: 'i1',
      phase: 'provider-succeeded',
      expectedEpoch: 'epoch-1',
      portable: true
    })
    expect(
      store3
        .listOwnedConversationsForSession('chat-rewind')
        .map((e) => e.providerSessionId)
        .sort()
    ).toEqual(['codex-rw-1', 'codex-rw-2'])

    await runClear(store3, 'chat-pi-1', 2, 'op-clear-pi')
    expect(store3.findOwnedConversations('pi', piRowId)).toMatchObject([
      { provider: 'pi', nativeId: piPath, providerSessionId: piRowId, sessionId: 'chat-pi-1' }
    ])
    await runClear(store3, 'chat-same-claude', 2, 'op-same-1')
    await runClear(store3, 'chat-same-codex', 2, 'op-same-2')
    expect(store3.findOwnedConversations('claude', sharedId)[0]?.sessionId).toBe('chat-same-claude')
    expect(store3.findOwnedConversations('codex', sharedId)[0]?.sessionId).toBe('chat-same-codex')
    await expect(runClear(store3, 'chat-clear', 999, 'op-stale')).rejects.toThrow()
    expect(store3.listOwnedConversationsForSession('chat-clear')).toHaveLength(1)

    await closeTestAgentSessionDatabase(dir)
    const reopened = await openTestAgentSessionRecordStore(dir)
    expect(reopened.findOwnedConversations('claude', 'claude-1')[0]?.sessionId).toBe('chat-clear')
    expect(reopened.findOwnedConversations('claude', 'claude-sw-1')[0]?.sessionId).toBe(
      'chat-switch'
    )
    expect(reopened.findOwnedConversations('pi', piRowId)[0]?.sessionId).toBe('chat-pi-1')
    expect(reopened.findOwnedConversations('claude', sharedId)[0]?.sessionId).toBe(
      'chat-same-claude'
    )
    expect(reopened.findOwnedConversations('codex', sharedId)[0]?.sessionId).toBe('chat-same-codex')
    expect(
      (await openTestAgentSessionRecordStore(dir, { mode: 'observe' })).findOwnedConversations(
        'pi',
        piRowId
      )[0]?.sessionId
    ).toBe('chat-pi-1')
  })

  it('retains displaced rows after the last idle chat and journal pages are gone, derives upgraded handoffs, and suppresses older-build deletes', async () => {
    const dir = tempDir()
    const idle = releasedRecord('chat-idle-last', 'claude', ['claude-idle-1'])
    await seedTestAgentSessionRecordStore(dir, { records: [idle] })
    await withTestAgentSessionDatabase(dir, (db) =>
      db
        .prepare(
          `INSERT INTO journal_chat_state (session_id, workspace_id, epoch, last_sequence, last_activity_at)
           VALUES (?, 'workspace-1', 'e1', 1, ?)`
        )
        .run('chat-idle-last', NOW - 100_000)
    )
    const store = await openTestAgentSessionRecordStore(dir)
    expect(
      await store.forgetIdleChat(
        { sessionId: 'chat-idle-last', location: idle.location, idleBefore: NOW },
        async () => true
      )
    ).toBe(true)
    expect(store.deletedChats.hasSession('chat-idle-last')).toBe(false)
    await closeTestAgentSessionDatabase(dir)
    await withTestAgentSessionDatabase(dir, (db) => {
      expect(
        runJournalTransaction(db, () => discardForgottenJournalChatPage(db, 'chat-idle-last'))
      ).toEqual({
        kind: 'chat-discard',
        more: false,
        bytes: 0,
        discarded: true
      })
      expect(db.prepare('SELECT COUNT(*) AS n FROM agent_session_records').get()).toEqual({ n: 0 })
      expect(db.prepare('SELECT COUNT(*) AS n FROM journal_chat_state').get()).toEqual({ n: 0 })
      expect(readAgentSessionOwnedConversations(db)).toEqual([
        {
          provider: 'claude',
          nativeId: 'claude-idle-1',
          sessionId: 'chat-idle-last',
          accountHomeJson: JSON.stringify(CLAUDE_HOME)
        }
      ])
    })
    const reopenedIdle = await openTestAgentSessionRecordStore(dir)
    expect(reopenedIdle.holdsRecords()).toBe(false)
    expect(reopenedIdle.findOwnedConversations('claude', 'claude-idle-1')[0]?.sessionId).toBe(
      'chat-idle-last'
    )

    // Upgrade previousHandleChain derivation, persistence on handoff clear, older-build delete suppression, and read-only missing table.
    const upgDir = tempDir()
    const orig = releasedRecord('chat-upgrade', 'claude', ['claude-old-1'])
    await seedTestAgentSessionRecordStore(upgDir, {
      records: [
        releasedRecord('chat-upgrade', 'codex', [], {
          accountHome: CODEX_HOME,
          providerContextBoundary: { operationId: 'sw-upg', afterFence: 2, clearedAt: NOW },
          providerHandoff: {
            fromProvider: 'claude',
            toProvider: 'codex',
            switchedAt: NOW,
            previousHandleChain: encodePersistedAgentSessionProviderHandleChain(
              orig.providerHandleChain
            ),
            previousAccountHome: CLAUDE_HOME,
            switchBoundaryOperationId: 'sw-upg',
            contextRequired: true
          }
        })
      ]
    })
    const upgStore = await openTestAgentSessionRecordStore(upgDir)
    expect(upgStore.findOwnedConversations('claude', 'claude-old-1')[0]?.sessionId).toBe(
      'chat-upgrade'
    )
    await upgStore.updateRecord('chat-upgrade', { kind: 'clear-provider-handoff', now: NOW + 1 })
    await closeTestAgentSessionDatabase(upgDir)
    await withTestAgentSessionDatabase(upgDir, (db) => {
      expect(readAgentSessionOwnedConversations(db)).toHaveLength(1)
      db.prepare('DELETE FROM agent_session_records WHERE session_id = ?').run('chat-upgrade')
      db.prepare('INSERT OR REPLACE INTO agent_session_store_meta (key, value) VALUES (?, ?)').run(
        'chat.deleted:chat-upgrade',
        JSON.stringify({ chatId: 'chat-upgrade', sessionIds: ['chat-upgrade'], conversations: [] })
      )
    })
    expect(
      (await openTestAgentSessionRecordStore(upgDir)).isDeletedConversation(
        'claude',
        'claude-old-1'
      )
    ).toBe(true)

    const preTable = join(tempDir(), 'pre-table.db')
    const seed = new Database(preTable)
    seed.exec(JOURNAL_DOMAIN_SCHEMA_001)
    seed.pragma('user_version = 2')
    seed.close()
    const ro = new Database(preTable, { readonly: true, fileMustExist: true })
    cleanup.push(() => ro.close())
    expect(readAgentSessionOwnedConversations(ro)).toEqual([])
  })

  it.each([300, 3_000, 30_000])(
    'keeps statement counts constant per write with %i displaced rows',
    (seedRows) => {
      const { db } = openJournalDomainDatabase(join(tempDir(), `scale-${seedRows}.db`))
      cleanup.push(() => db.close())
      runJournalTransaction(db, () => {
        const insert = db.prepare(
          'INSERT INTO agent_session_owned_conversations (provider, native_id, session_id, account_home_json) VALUES (?, ?, ?, ?)'
        )
        const home = JSON.stringify(CLAUDE_HOME)
        for (let i = 0; i < seedRows; i++) {
          insert.run('claude', `seeded-${i}`, `old-chat-${i}`, home)
        }
        insertRecord(
          db,
          agentSessionRecordFixture(
            agentSessionLeaseFixture({
              sessionId: 'live-sess-1',
              claimStatus: 'live',
              provenHandleLinkId: 'link-1',
              runtimeFence: 2,
              unreconciled: false
            })
          )
        )
        insertRecord(db, releasedRecord('clear-sess-1', 'claude', ['clear-c1']))
        insertRecord(db, releasedRecord('idle-sess-1', 'claude', ['idle-c1']))
        insertRecord(db, releasedRecord('del-sess-1', 'claude', ['del-c1']))
        insert.run('claude', 'del-old-1', 'del-sess-1', home)
      })

      let ownedStatements = 0
      const originalPrepare = db.prepare.bind(db)
      vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
        const stmt = originalPrepare(sql)
        if (sql.includes('agent_session_owned_conversations')) {
          ownedStatements += 1
        }
        return stmt
      })
      const measure = (input: AgentSessionStoreMutation) => {
        ownedStatements = 0
        runJournalTransaction(db, () =>
          applyJournalWriterStoreEffect(db, { kind: 'store', mutation: { input } })
        )
        return ownedStatements
      }
      const location = releasedRecord('idle-sess-1', 'claude', ['idle-c1']).location
      expect(
        measure({
          kind: 'command',
          command: {
            kind: 'renew',
            renewals: [
              {
                sessionId: 'live-sess-1',
                fence: 2,
                childProbe: { outcome: 'identity-matched', matchedOn: ['spawn-token'] },
                now: NOW + 1000
              }
            ],
            leaseTtlMs: 30_000
          }
        })
      ).toBe(0)
      expect(measure(clearMutation('clear-sess-1', 2, 'op-scale-clear-1'))).toBe(1)
      expect(measure(clearMutation('clear-sess-1', 2, 'op-scale-clear-2'))).toBe(0)
      expect(
        measure({
          kind: 'command',
          command: {
            kind: 'forget-idle',
            sessionId: 'idle-sess-1',
            location,
            idleBefore: NOW,
            legacyTabIds: [],
            tabless: true
          }
        })
      ).toBe(1)
      expect(
        measure({
          kind: 'command',
          command: {
            kind: 'forget-chat',
            chatId: 'del-sess-1',
            sessionIds: ['del-sess-1'],
            conversations: [
              { provider: 'claude', providerSessionId: 'del-c1' },
              { provider: 'claude', providerSessionId: 'del-old-1' }
            ],
            legacyTabIds: []
          }
        })
      ).toBe(1)
    }
  )
})
