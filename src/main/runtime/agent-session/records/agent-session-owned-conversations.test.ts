import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copyStructuredChatConversation } from '../../../ai-vault/structured-sessions/structured-chat-conversation-copy'
import {
  assertLegacyAiVaultResumeAllowed,
  findResumeOwnership,
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSessions
} from '../../../ai-vault/structured-sessions/structured-session-ownership'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { runJournalTransaction } from '../../../native-chat/agent-session-journal/database/journal-database'
import { journalDeletedSession } from '../../../native-chat/agent-session-journal/journal-deleted-chats'
import { applyJournalWriterStoreEffect } from '../../../native-chat/agent-session-journal/journal-writer-store-effect'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { buildProviderSwitchHandoff } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff'
import {
  acceptHandoff,
  applyStore,
  clearChat,
  forgetChat,
  forgetIdle,
  HOMES,
  NOW,
  openOwnedTestDatabase,
  releasedChat,
  saveRecords,
  switchedChat
} from './agent-session-owned-conversations.test-fixture'
import { AgentSessionOwnedConversationsIndex } from './agent-session-owned-conversations-index'
import {
  seedTestAgentSessionRecordStore,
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

const clear = (store: Store, sessionId: string, operationId: string) => {
  const { clear: request, operation } = clearChat(sessionId, operationId)
  return store.commitOperationReceipt(store.conversationReceipts.clear(() => request, operation))
}

describe('displaced conversation ownership', () => {
  it('keeps each lost identity with its chat through clear, switch, idle cleanup, handoff and restart, and guards its terminal resume', async () => {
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
        switchedChat('chat-handoff', handoffIds)
      ]
    })
    await withTestAgentSessionDatabase(dir, (db) => {
      db.exec(`INSERT INTO agent_session_owned_conversations VALUES
        ('claude', 'adopted-1', 'forgotten-chat', NULL), ('claude', 'deleted-1', 'deleted-chat', NULL),
        ('claude', 'active-1', 'chat-active', NULL), ('claude', 'unread-1', 'unreadable-chat', NULL);
        INSERT INTO agent_session_records VALUES ('unreadable-chat', '{}');
        INSERT INTO agent_session_store_meta VALUES ('chat.deleted:deleted-chat',
          '{"chatId":"deleted-chat","sessionIds":["deleted-chat"],"conversations":[]}');
        INSERT INTO journal_chat_state (session_id, workspace_id, epoch, last_sequence, last_activity_at)
        VALUES ('chat-idle', 'workspace-1', 'e1', 1, ${NOW - 100_000})`)
    })
    const owners = (store: Store) =>
      [...handoffIds, 'clear-1', 'switch-1', 'idle-1'].map(
        (id) => store.findOwnedConversations('claude', id)[0]?.sessionId
      )

    const store = await openTestAgentSessionRecordStore(dir)
    const expected = ['chat-handoff', 'deleted-chat', 'chat-active', 'unreadable-chat']
    expect(owners(store).slice(0, 4)).toEqual(expected)
    await clear(store, 'chat-clear', 'op-clear-1')
    await clear(store, 'chat-clear', 'op-clear-2')
    await clear(store, 'chat-codex', 'op-clear-3')
    await clear(store, 'chat-pi-1', 'op-clear-pi')
    await store.updateRecord('chat-switch', {
      kind: 'commit-provider-switch',
      commit: {
        provider: 'codex',
        accountHome: HOMES.codex,
        handoff: buildProviderSwitchHandoff({
          record: store.getRecord('chat-switch')!,
          previousHandoff: undefined,
          fromProvider: 'claude',
          targetProvider: 'codex',
          switchBoundaryOperationId: 'sw-new',
          now: NOW
        }),
        switchBoundaryOperationId: 'sw-new',
        now: NOW
      }
    })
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

    const reopened = await openTestAgentSessionRecordStore(dir)
    expect(owners(reopened)).toEqual([...expected, 'chat-clear', 'chat-switch', 'chat-idle'])
    expect(reopened.findOwnedConversations('codex', 'clear-1')[0]?.sessionId).toBe('chat-codex')
    expect(reopened.findOwnedConversations('pi', piRowId)[0]).toMatchObject({
      nativeId: piPath,
      sessionId: 'chat-pi-1'
    })
    expect(reopened.findOwnedConversations('claude', 'adopted-1')[0]?.accountHomeJson).toBe(
      JSON.stringify(HOMES.claude)
    )
    // The live chat's earlier transcript refuses a terminal resume.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these lookups read only the host's store.
    setStructuredAgentSessionHost({ deps: { store: reopened } } as never)
    const resume = {
      executionHostId: 'local',
      codexHome: null,
      agent: 'claude',
      fork: false
    } as const
    expect(() =>
      assertLegacyAiVaultResumeAllowed({
        ...resume,
        sessionId: 'adopted-1',
        filePath: '/home/dev/.claude-work/projects/r/adopted-1.jsonl'
      })
    ).toThrow('agent_session_ownership_unknown')
    expect(findResumeOwnership({ ...resume, sessionId: 'adopted-1', filePath: '' })).toMatchObject({
      sessionId: 'chat-handoff',
      ownerProvider: 'codex',
      displaced: true,
      key: { home: HOMES.claude }
    })

    expect(
      await reopened.forgetChat({
        chatId: 'chat-handoff',
        sessionIds: ['chat-handoff'],
        conversations: handoffIds.map((id) => ({ provider: 'claude', providerSessionId: id }))
      })
    ).toBe(true)
    expect(reopened.listOwnedConversationsForSession('chat-handoff')).toEqual([])
    expect(reopened.isDeletedConversation('claude', 'adopted-1')).toBe(true)
  })

  it('offers a chat-adapter terminal copy of an earlier conversation only under the chat’s agent and account', async () => {
    const opencode = { kind: 'opencode', locator: { kind: 'unmanaged' } } as const
    const omp = (path: string) => ({ variable: 'PI_CODING_AGENT_DIR', path })
    const homes = { opencode, opencode2: opencode, omp: omp('/a'), claude: HOMES.claude }
    const chatHomes = { ...homes, 'omp@b': omp('/b'), codex: HOMES.codex }
    const local = 'local' as const
    const base = releasedChat('chat-1', 'claude', [])
    const sources = ['opencode', 'opencode2', 'omp', 'claude'] as const
    const chats = [...sources.slice(0, 3), 'omp@b', 'codex'] as const
    const results: unknown[] = []
    for (const source of sources) {
      for (const chat of chats) {
        const provider = chat === 'omp@b' ? 'omp' : chat
        const record = { ...base, provider, accountHome: chatHomes[chat] }
        const view = agentSessionConversationView(record)
        const row = { sessionId: 'ses_1', agent: source, filePath: '', executionHostId: local }
        const accountHomeJson = JSON.stringify(homes[source])
        const owned = new AgentSessionOwnedConversationsIndex(
          [{ provider: source, sessionId: 'chat-1', nativeId: 'ses_1', accountHomeJson }],
          { records: new Map(), unreadableRecords: new Map() }
        ).forOwner('chat-1')
        const store = {
          listConversations: () => [view],
          conversationsKeyedBy: () => [],
          getConversation: () => view,
          getRecord: () => record,
          selectWritableRecord: () => ({ kind: 'writable' }),
          requireWritableRecord: () => record,
          findOwnedConversations: () => owned,
          listOwnedConversationsForSession: () => owned
        }
        const adapter = { copyConversation: async () => ({ sessionId: 'ses_copy', filePath: '' }) }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: projection and copy read only these members.
        setStructuredAgentSessionHost({ deps: { store, adapter } } as never)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: projection reads only these row fields.
        const listing = { sessions: [row] } as never
        const [listed] = projectStructuredAiVaultSessions(
          listing,
          OPENS_EVERY_STRUCTURED_CHAT
        ).sessions
        const copy = copyStructuredChatConversation({ ...row, fork: true, codexHome: null })
        const copied = await copy.then((r) => r?.forkedSession?.agent).catch(() => 'refused')
        results.push([listed.structuredSession?.sessionId, !listed.cliCopyUnavailable, copied])
      }
    }
    // Claude and Codex fork through their own CLI, so their rows stay offered.
    expect(results).toEqual(
      sources.flatMap((source) =>
        chats.map((chat) =>
          source === 'claude'
            ? ['chat-1', true, undefined]
            : source === chat
              ? ['chat-1', true, source]
              : ['chat-1', false, 'refused']
        )
      )
    )
  })

  it('trusts only the committed tombstone after a rolled-back delete of a longer lineage', () => {
    const { db, close } = openOwnedTestDatabase()
    cleanup.push(close)
    const child = releasedChat('chat-child', 'claude', ['child-1'])
    saveRecords(db, [
      releasedChat('chat-root', 'claude', [], {
        conversationCommand: {
          command: 'clear',
          phase: 'committed',
          state: 'completed',
          replacementSessionId: 'chat-child',
          operationId: 'clear-root',
          callerKey: 'c'
        }
      }),
      child
    ])
    const forget = (sessionIds: string[]) =>
      applyJournalWriterStoreEffect(db, {
        kind: 'store',
        mutation: { input: forgetChat('chat-root', sessionIds) }
      }).value
    expect(() =>
      runJournalTransaction(db, () => {
        forget(['chat-root', 'chat-child'])
        throw new Error('abort')
      })
    ).toThrow('abort')
    expect(applyStore(db, forgetIdle(child)).value).toBe(true)
    expect(runJournalTransaction(db, () => forget(['chat-root']))).toBe(true)
    expect([
      journalDeletedSession(db, 'chat-root'),
      journalDeletedSession(db, 'chat-child'),
      acceptHandoff(db, 'child-1', 'chat-child'),
      acceptHandoff(db, 'root-1', 'chat-root')
    ]).toEqual([true, false, 1, 0])
  })
})
