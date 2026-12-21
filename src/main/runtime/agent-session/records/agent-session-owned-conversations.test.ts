import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { encodePersistedAgentSessionProviderHandleChain } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  assertLegacyAiVaultResumeAllowed,
  findResumeOwnership
} from '../../../ai-vault/structured-sessions/structured-session-ownership'
import { openJournalDomainDatabase } from '../../../native-chat/agent-session-journal/database/journal-domain-database'
import { runJournalTransaction } from '../../../native-chat/agent-session-journal/database/journal-database'
import {
  journalDeletedSession,
  writeDeletedChat
} from '../../../native-chat/agent-session-journal/journal-deleted-chats'
import { applyJournalWriterStoreEffect } from '../../../native-chat/agent-session-journal/journal-writer-store-effect'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { buildProviderSwitchHandoff } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff'
import {
  HOMES,
  NOW,
  ownedLinks,
  releasedChat
} from './agent-session-owned-conversations.test-fixture'
import { writeAgentSessionOwnedConversations } from './agent-session-owned-conversations-table'
import type { AgentSessionStoreCommand } from './agent-session-store-command'
import {
  seedTestAgentSessionRecordStore,
  storedTestAgentSessionRecord,
  withTestAgentSessionDatabase
} from './agent-session-record-store-persistence.test-fixture'
import {
  closeTestAgentSessionDatabase,
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore
} from './agent-session-record-store-test-harness'

type Store = Awaited<ReturnType<typeof openTestAgentSessionRecordStore>>

const cleanup: (() => void)[] = []
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await closeTestAgentSessionRecordStores()
  cleanup.splice(0).forEach((fn) => fn())
})

const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-owned-conv-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const clear = (store: Store, sessionId: string, operationId: string) =>
  store.commitOperationReceipt(
    store.conversationReceipts.clear(
      () => ({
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
      }),
      { callerKey: 'c', operationId }
    )
  )

const switchToCodex = (store: Store, sessionId: string, operationId: string) =>
  store.updateRecord(sessionId, {
    kind: 'commit-provider-switch',
    commit: {
      provider: 'codex',
      accountHome: HOMES.codex,
      handoff: buildProviderSwitchHandoff({
        record: store.getRecord(sessionId)!,
        previousHandoff: undefined,
        fromProvider: 'claude',
        targetProvider: 'codex',
        switchBoundaryOperationId: operationId,
        now: NOW
      }),
      switchBoundaryOperationId: operationId,
      now: NOW
    }
  })

describe('displaced conversation ownership', () => {
  it('keeps each lost identity with its chat through clear, switch, idle cleanup, handoff acceptance and restart', async () => {
    const dir = tempDir()
    const piRowId = '019fd532-7c11-7a90-b6de-4e1a2c3d5f99'
    const piPath = `/home/dev/.pi/agent/sessions/2026-08-11T00-00-00-000Z_${piRowId}.jsonl`
    // An older build adopted these IDs into chat-handoff, then switched it to Codex.
    const handoffIds = ['adopted-1', 'deleted-1', 'active-1', 'unread-1']
    await seedTestAgentSessionRecordStore(dir, {
      records: [
        releasedChat('chat-clear', 'claude', ['clear-1', 'clear-1']),
        releasedChat('chat-codex', 'codex', ['clear-1']),
        releasedChat('chat-switch', 'claude', ['switch-1']),
        releasedChat('chat-pi-1', 'pi', [piPath]),
        releasedChat('chat-idle', 'claude', ['idle-1']),
        releasedChat('chat-active', 'claude', ['active-head']),
        releasedChat('chat-handoff', 'codex', [], {
          providerContextBoundary: { operationId: 'sw-old', afterFence: 2, clearedAt: NOW },
          providerHandoff: {
            fromProvider: 'claude',
            toProvider: 'codex',
            switchedAt: NOW,
            previousHandleChain: encodePersistedAgentSessionProviderHandleChain(
              ownedLinks('claude', handoffIds, 'chat-handoff-prev')
            ),
            previousAccountHome: HOMES.claude,
            switchBoundaryOperationId: 'sw-old',
            contextRequired: true
          }
        })
      ]
    })
    await withTestAgentSessionDatabase(dir, (db) => {
      const insert = db.prepare(
        'INSERT INTO agent_session_owned_conversations VALUES (?, ?, ?, NULL)'
      )
      handoffIds.forEach((id, i) =>
        insert.run(
          'claude',
          id,
          ['forgotten-chat', 'deleted-chat', 'chat-active', 'unreadable-chat'][i]
        )
      )
      db.prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)').run(
        'unreadable-chat',
        '{}'
      )
      writeDeletedChat(db, {
        chatId: 'deleted-chat',
        sessionIds: ['deleted-chat'],
        conversations: []
      })
      db.prepare(
        `INSERT INTO journal_chat_state (session_id, workspace_id, epoch, last_sequence, last_activity_at)
         VALUES ('chat-idle', 'workspace-1', 'e1', 1, ?)`
      ).run(NOW - 100_000)
    })
    const owners = (store: Store) =>
      [...handoffIds, 'clear-1', 'switch-1', 'idle-1'].map(
        (id) => store.findOwnedConversations('claude', id)[0]?.sessionId
      )

    const store = await openTestAgentSessionRecordStore(dir)
    expect(owners(store).slice(0, 4)).toEqual([
      'chat-handoff',
      'deleted-chat',
      'chat-active',
      'unreadable-chat'
    ])
    await clear(store, 'chat-clear', 'op-clear-1')
    await clear(store, 'chat-clear', 'op-clear-2')
    await clear(store, 'chat-codex', 'op-clear-3')
    await clear(store, 'chat-pi-1', 'op-clear-pi')
    await switchToCodex(store, 'chat-switch', 'sw-new')
    await store.updateRecord('chat-switch', {
      kind: 'commit-provider-switch',
      commit: { provider: 'claude', accountHome: HOMES.claude, restorePrevious: true, now: NOW + 1 }
    })
    const idle = store.getRecord('chat-idle')!
    expect(
      await store.forgetIdleChat(
        { sessionId: 'chat-idle', location: idle.location, idleBefore: NOW },
        async () => true
      )
    ).toBe(true)
    await store.updateRecord('chat-handoff', { kind: 'clear-provider-handoff', now: NOW + 2 })
    await closeTestAgentSessionDatabase(dir)

    const expected = [
      'chat-handoff',
      'deleted-chat',
      'chat-active',
      'unreadable-chat',
      'chat-clear',
      'chat-switch',
      'chat-idle'
    ]
    const reopened = await openTestAgentSessionRecordStore(dir)
    expect(owners(reopened)).toEqual(expected)
    expect(reopened.findOwnedConversations('codex', 'clear-1')[0]?.sessionId).toBe('chat-codex')
    expect(reopened.findOwnedConversations('pi', piRowId)[0]).toMatchObject({
      nativeId: piPath,
      sessionId: 'chat-pi-1'
    })
    expect(reopened.findOwnedConversations('claude', 'adopted-1')[0]?.accountHomeJson).toBe(
      JSON.stringify(HOMES.claude)
    )

    expect(
      await reopened.forgetChat({
        chatId: 'chat-handoff',
        sessionIds: ['chat-handoff'],
        conversations: handoffIds.map((providerSessionId) => ({
          provider: 'claude',
          providerSessionId
        }))
      })
    ).toBe(true)
    expect(reopened.listOwnedConversationsForSession('chat-handoff')).toEqual([])
    expect(reopened.isDeletedConversation('claude', 'adopted-1')).toBe(true)
  })

  it('refuses terminal resume of an earlier transcript a live chat still owns', async () => {
    const dir = tempDir()
    await seedTestAgentSessionRecordStore(dir, {
      records: [releasedChat('chat-guard', 'claude', ['guard-1'])]
    })
    const store = await openTestAgentSessionRecordStore(dir)
    await switchToCodex(store, 'chat-guard', 'sw-guard')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these lookups read only the host's store.
    setStructuredAgentSessionHost({ deps: { store } } as never)
    const resume = {
      executionHostId: 'local',
      codexHome: null,
      agent: 'claude',
      fork: false
    } as const
    expect(() =>
      assertLegacyAiVaultResumeAllowed({
        ...resume,
        sessionId: 'guard-1',
        filePath: '/home/dev/.claude-work/projects/r/guard-1.jsonl'
      })
    ).toThrow('agent_session_ownership_unknown')
    expect(findResumeOwnership({ ...resume, sessionId: 'guard-1', filePath: '' })).toMatchObject({
      sessionId: 'chat-guard',
      ownerProvider: 'codex',
      displaced: true,
      key: { home: HOMES.claude }
    })
  })

  it('trusts only the committed tombstone after a rolled-back delete of a longer lineage', () => {
    const { db } = openJournalDomainDatabase(join(tempDir(), 'domain.db'))
    cleanup.push(() => db.close())
    const save = db.prepare(
      'INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)'
    )
    const root = releasedChat('chat-root', 'claude', [], {
      conversationCommand: {
        command: 'clear',
        phase: 'committed',
        state: 'completed',
        replacementSessionId: 'chat-child',
        operationId: 'clear-root',
        callerKey: 'c'
      }
    })
    const child = releasedChat('chat-child', 'claude', ['child-1'])
    for (const record of [root, child]) {
      save.run(record.sessionId, JSON.stringify(storedTestAgentSessionRecord(record)))
    }
    const apply = (command: AgentSessionStoreCommand) =>
      applyJournalWriterStoreEffect(db, {
        kind: 'store',
        mutation: { input: { kind: 'command', command } }
      }).value
    const forget = (sessionIds: string[]) =>
      apply({
        kind: 'forget-chat',
        chatId: 'chat-root',
        sessionIds,
        conversations: [],
        legacyTabIds: []
      })
    expect(() =>
      runJournalTransaction(db, () => {
        forget(['chat-root', 'chat-child'])
        throw new Error('abort')
      })
    ).toThrow('abort')
    const idle = {
      kind: 'forget-idle',
      sessionId: 'chat-child',
      location: child.location,
      idleBefore: NOW,
      legacyTabIds: [],
      tabless: true
    } as const
    expect(runJournalTransaction(db, () => apply(idle))).toBe(true)
    expect(runJournalTransaction(db, () => forget(['chat-root']))).toBe(true)
    const handoff = (nativeId: string, prior: string) =>
      runJournalTransaction(db, () => {
        db.prepare(
          'INSERT OR REPLACE INTO agent_session_owned_conversations VALUES (?, ?, ?, NULL)'
        ).run('claude', nativeId, prior)
        return writeAgentSessionOwnedConversations(db, {
          upsert: [],
          upsertOverAbsent: [
            { provider: 'claude', nativeId, sessionId: 'new-owner', accountHomeJson: null }
          ],
          removeBySessionIds: []
        }).upsertOverAbsent.length
      })
    expect([
      journalDeletedSession(db, 'chat-root'),
      journalDeletedSession(db, 'chat-child'),
      handoff('child-1', 'chat-child'),
      handoff('root-1', 'chat-root')
    ]).toEqual([true, false, 1, 0])
  })
})
