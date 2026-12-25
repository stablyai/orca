import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  historyRowOwnershipLookup,
  resumeCommandOwners
} from '../../../ai-vault/structured-sessions/history-row-ownership-lookup'
import { parseResumeInvocations } from '../../../ai-vault/structured-sessions/resume-invocations'
import { copyStructuredChatConversation } from '../../../ai-vault/structured-sessions/structured-chat-conversation-copy'
import { historyRowsOfChatsNamed } from '../../../ai-vault/structured-sessions/structured-chat-name-search'
import {
  assertLegacyAiVaultResumeAllowed,
  findResumeOwnership,
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSessions
} from '../../../ai-vault/structured-sessions/structured-session-ownership'
import { historySession } from '../../../ai-vault/structured-sessions/structured-session-ownership.test-support'
import { runJournalTransaction } from '../../../native-chat/agent-session-journal/database/journal-database'
import { journalDomainDatabasePath } from '../../../native-chat/agent-session-journal/database/journal-host-database'
import { applyJournalWriterStoreEffect } from '../../../native-chat/agent-session-journal/journal-writer-store-effect'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { buildProviderSwitchHandoff } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff'
import { deleteOrcaChat } from '../../../native-chat/chat-deletion/orca-chat-delete'
import {
  attachStoreHost,
  claudePast,
  deleteRuntime,
  HOMES,
  NOW,
  releasedChat
} from './agent-session-past-conversations.test-fixture'
import { writeAgentSessionPastConversations } from './agent-session-past-conversation-rows'
import type { AgentSessionRecordCommand } from './agent-session-record-command'
import { loadAgentSessionStoreRows } from './agent-session-record-rows'
import {
  seedTestAgentSessionRecordStore,
  withTestAgentSessionDatabase
} from './agent-session-record-store-persistence.test-fixture'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore
} from './agent-session-record-store-test-harness'

type Store = Awaited<ReturnType<typeof openTestAgentSessionRecordStore>>

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-past-conv-'))
})
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await closeTestAgentSessionRecordStores()
  rmSync(dir, { recursive: true, force: true })
})

async function openStore(): Promise<Store> {
  const store = await openTestAgentSessionRecordStore(dir)
  attachStoreHost(store)
  return store
}

async function storeOf(...records: AgentSessionRecord[]): Promise<Store> {
  await seedTestAgentSessionRecordStore(dir, { records })
  return openStore()
}

async function restarted(): Promise<Store> {
  await closeTestAgentSessionRecordStores()
  return openStore()
}

/** The saved links as `chat:conversation`, oldest first. */
const savedLinks = () =>
  withTestAgentSessionDatabase(dir, (db) =>
    db
      .prepare('SELECT session_id, native_id FROM agent_session_past_conversations ORDER BY rowid')
      .all()
      .map((row) => `${String(row.session_id)}:${String(row.native_id)}`)
  )

function switchCommand(
  record: AgentSessionRecord,
  provider: 'codex' | 'gemini',
  now = NOW
): Extract<AgentSessionRecordCommand, { kind: 'commit-provider-switch' }> {
  const switchBoundaryOperationId = `sw-${provider}-${now}`
  const handoff = buildProviderSwitchHandoff({
    record,
    previousHandoff: undefined,
    fromProvider: record.provider,
    targetProvider: provider,
    switchBoundaryOperationId,
    now
  })
  return {
    kind: 'commit-provider-switch',
    commit: { provider, accountHome: HOMES[provider], handoff, switchBoundaryOperationId, now }
  }
}

const switchTo = (store: Store, sessionId: string, provider: 'codex' | 'gemini', now = NOW) =>
  store.updateRecord(sessionId, switchCommand(store.getRecord(sessionId)!, provider, now))

function clearChat(store: Store, sessionId: string, operationId: string) {
  const command = { command: 'clear', phase: 'committed', state: 'completed' } as const
  const operation = { callerKey: 'caller-1', operationId }
  const fence = store.getRecord(sessionId)!.lease.runtimeFence
  return store.commitOperationReceipt(
    store.conversationReceipts.clear(
      () => ({ sessionId, fence, command: { ...command, ...operation }, now: NOW }),
      operation
    )
  )
}

const claudeRow = (sessionId: string) =>
  historySession({
    id: `local:claude:${sessionId}`,
    agent: 'claude',
    sessionId,
    title: 'File title',
    filePath: `/c/${sessionId}.jsonl`
  })

const listed = (...sessions: ReturnType<typeof historySession>[]) =>
  projectStructuredAiVaultSessions(
    { sessions, issues: [], scannedAt: '2026-08-11T00:00:00.000Z' },
    OPENS_EVERY_STRUCTURED_CHAT
  ).sessions

/** Each listed Claude row with the chat it opens. */
const opened = (...ids: string[]) =>
  listed(...ids.map(claudeRow)).map((row) => `${row.sessionId}:${row.structuredSession?.sessionId}`)

const namedRows = (query: string) =>
  historyRowsOfChatsNamed(query).map(({ agent, sessionId }) => `${agent}:${sessionId}`)

describe('past conversations of a chat', () => {
  it('keeps every conversation a switch, /clear or rewind leaves, through a restart', async () => {
    const piId = '019fd532-7c11-7a90-b6de-4e1a2c3d5f99'
    const piPath = `/home/dev/.pi/agent/sessions/2026-08-11T00-00-00-000Z_${piId}.jsonl`
    const rewind = {
      operationId: 'rw-1',
      callerKey: 'caller-1',
      itemId: 'item-1',
      expectedEpoch: 'e1',
      phase: 'provider-succeeded',
      portable: true
    } as const
    await seedTestAgentSessionRecordStore(dir, {
      records: [
        releasedChat('switched', 'claude', ['c-1']),
        releasedChat('switched-twice', 'codex', ['x-2'], { pastConversations: claudePast('c-2') }),
        releasedChat('never-sent', 'claude', []),
        releasedChat('switched-back', 'claude', ['c-3']),
        releasedChat('chat-cleared', 'claude', ['c-5'], { pastConversations: claudePast('c-4') }),
        releasedChat('switched-cleared', 'claude', ['c-6']),
        releasedChat('chat-rewound', 'pi', [piPath], { rewind })
      ]
    })
    await withTestAgentSessionDatabase(dir, (db) => {
      db.prepare(
        "INSERT INTO journal_chat_state (session_id, workspace_id, epoch, last_sequence, last_activity_at) VALUES ('chat-rewound', 'workspace-1', 'e1', 1, ?)"
      ).run(NOW)
      applyJournalWriterStoreEffect(db, {
        kind: 'store',
        mutation: {
          input: { kind: 'rewind-complete', sessionId: 'chat-rewound', fence: 2, rewind }
        }
      })
    })
    const store = await openStore()
    await switchTo(store, 'switched', 'codex')
    await switchTo(store, 'switched-twice', 'gemini')
    await switchTo(store, 'never-sent', 'codex')
    await switchTo(store, 'switched-back', 'codex')
    await store.updateRecord('switched-back', {
      kind: 'commit-provider-switch',
      commit: { provider: 'claude', accountHome: HOMES.claude, restorePrevious: true, now: NOW + 1 }
    })
    await switchTo(store, 'switched-back', 'codex', NOW + 2)
    await clearChat(store, 'chat-cleared', 'clear-1')
    await clearChat(store, 'chat-cleared', 'clear-2')
    await switchTo(store, 'switched-cleared', 'codex')
    await clearChat(store, 'switched-cleared', 'clear-3')

    for (const at of [store, await restarted()]) {
      const past = (id: string) => at.getRecord(id)?.pastConversations
      expect(past('switched')).toEqual(claudePast('c-1'))
      expect(past('switched-twice')).toEqual([
        ...claudePast('c-2'),
        { provider: 'codex', nativeId: 'x-2' }
      ])
      expect(past('never-sent')).toBeUndefined()
      expect(past('switched-back')).toEqual(claudePast('c-3'))
      expect(past('chat-cleared')).toEqual(claudePast('c-4', 'c-5'))
      expect(past('switched-cleared')).toEqual(claudePast('c-6'))
      expect(past('chat-rewound')).toEqual([{ provider: 'pi', nativeId: piPath }])
    }
    expect(opened('c-1', 'c-2', 'c-3', 'c-5', 'c-6')).toEqual([
      'c-1:switched',
      'c-2:switched-twice',
      'c-3:switched-back',
      'c-5:chat-cleared',
      'c-6:switched-cleared'
    ])
    expect(historyRowOwnershipLookup()!({ agent: 'pi', sessionId: piId })?.sessionId).toBe(
      'chat-rewound'
    )
  })

  it('saves the link with its switch, or not at all when the switch rolls back', async () => {
    const chat = releasedChat('chat-switch', 'claude', ['c-1'])
    await seedTestAgentSessionRecordStore(dir, { records: [chat] })
    const commitSwitch = (fail: boolean) =>
      withTestAgentSessionDatabase(dir, (db) =>
        runJournalTransaction(db, () => {
          const command = switchCommand(chat, 'codex')
          applyJournalWriterStoreEffect(db, {
            kind: 'store',
            mutation: { input: { kind: 'record', sessionId: chat.sessionId, command } }
          })
          if (fail) {
            throw new Error('disk full')
          }
        })
      )
    await expect(commitSwitch(true)).rejects.toThrow('disk full')
    expect(await savedLinks()).toEqual([])
    await commitSwitch(false)
    expect(await savedLinks()).toEqual(['chat-switch:c-1'])
  })

  it('removes the links of a deleted or cleaned-up chat, and no other', async () => {
    const chats = ['chat-deleted', 'chat-cleaned', 'chat-kept'].map((id) =>
      releasedChat(id, 'codex', [`x-${id}`], { pastConversations: claudePast('shared', `c-${id}`) })
    )
    const store = await storeOf(...chats)
    expect(await deleteOrcaChat(deleteRuntime, 'chat-deleted')).toEqual({ outcome: 'deleted' })
    expect(await savedLinks()).toEqual([
      'chat-cleaned:shared',
      'chat-cleaned:c-chat-cleaned',
      'chat-kept:shared',
      'chat-kept:c-chat-kept'
    ])
    const forget = { sessionId: 'chat-cleaned', location: chats[1]!.location, idleBefore: NOW }
    expect(await store.forgetIdleChat(forget, async () => true)).toBe(true)
    expect(await savedLinks()).toEqual(['chat-kept:shared', 'chat-kept:c-chat-kept'])
  })

  it('drops links an older build left behind, but keeps those of a chat it cannot read', async () => {
    const records = ['deleted-by-older', 'chat-unreadable', 'chat-kept'].map((id) =>
      releasedChat(id, 'codex', [], { pastConversations: claudePast(`c-${id}`) })
    )
    await seedTestAgentSessionRecordStore(dir, { records })
    await withTestAgentSessionDatabase(dir, (db) => {
      db.exec("DELETE FROM agent_session_records WHERE session_id = 'deleted-by-older'")
      db.exec(
        "UPDATE agent_session_records SET record_json = '{' WHERE session_id = 'chat-unreadable'"
      )
    })
    await openStore()
    expect(await savedLinks()).toEqual([
      'chat-unreadable:c-chat-unreadable',
      'chat-kept:c-chat-kept'
    ])
  })

  it('opens every chat when its saved links are damaged, duplicated or missing', async () => {
    await seedTestAgentSessionRecordStore(dir, {
      records: [releasedChat('chat-dup', 'claude', ['c-new'])]
    })
    await withTestAgentSessionDatabase(dir, (db) => {
      db.exec('DROP TABLE agent_session_past_conversations')
      const loaded = loadAgentSessionStoreRows(db).records.get('chat-dup')
      expect(loaded?.providerHandleChain).toHaveLength(1)
      expect(loaded?.pastConversations).toBeUndefined()
      // No constraints, so it can hold what only damage could leave; links save by column name.
      db.exec(`CREATE TABLE agent_session_past_conversations (added, provider, native_id, session_id);
        INSERT INTO agent_session_past_conversations (session_id, provider, native_id) VALUES
          ('chat-dup', 'claude', 'c-old'), ('chat-dup', 123, 'c-bad'), ('chat-dup', 'claude', NULL),
          ('chat-dup', 'claude', x'00'), ('chat-dup', 'claude', ''), (NULL, NULL, NULL),
          ('chat-dup', 'claude', 'c-old')`)
    })
    const store = await openStore()
    // Builds the index first, so the switch has to update it.
    expect(opened('c-old')).toEqual(['c-old:chat-dup'])
    await switchTo(store, 'chat-dup', 'codex')

    for (const reopen of [async () => store, restarted]) {
      const at = await reopen()
      expect(at.getRecord('chat-dup')?.pastConversations).toEqual(
        claudePast('c-old', 'c-old', 'c-new')
      )
      expect(opened('c-new')).toEqual(['c-new:chat-dup'])
    }
  })

  const COLUMNS = 'session_id TEXT NOT NULL, provider TEXT NOT NULL, native_id TEXT NOT NULL'

  it.each([
    ['lacks a column', COLUMNS.replace('native_id', 'renamed_id')],
    ['requires a column this build cannot fill', `${COLUMNS}, added TEXT NOT NULL`],
    ['has an unreadable page', null]
  ])('opens, switches and deletes chats when the link table %s', async (_case, columns) => {
    const records = ['chat-switched', 'chat-deleted'].map((id) =>
      releasedChat(id, 'claude', [`c-${id}`], { pastConversations: claudePast(`old-${id}`) })
    )
    await seedTestAgentSessionRecordStore(dir, { records })
    const damage = await withTestAgentSessionDatabase(dir, (db) => {
      if (columns) {
        const added = columns.includes('added') ? ", 'kept'" : ''
        db.exec(`DROP TABLE agent_session_past_conversations;
          CREATE TABLE agent_session_past_conversations (${columns});
          INSERT INTO agent_session_past_conversations VALUES ('chat-switched', 'claude', 'c-old'${added})`)
        return null
      }
      db.pragma('wal_checkpoint(TRUNCATE)')
      const page = db
        .prepare(
          "SELECT rootpage FROM sqlite_master WHERE name = 'agent_session_past_conversations'"
        )
        .get()?.rootpage
      const size = Number(db.pragma('page_size', { simple: true }))
      return { offset: (Number(page) - 1) * size, bytes: Buffer.alloc(size, 0xff) }
    })
    const file = journalDomainDatabasePath(dir)
    if (damage) {
      const handle = openSync(file, 'r+')
      writeSync(handle, damage.bytes, 0, damage.bytes.length, damage.offset)
      closeSync(handle)
    }
    /** What the damaged table holds, in whichever form it can still be read. */
    const table = () =>
      damage
        ? readFileSync(file).subarray(damage.offset, damage.offset + damage.bytes.length)
        : withTestAgentSessionDatabase(dir, (db) =>
            db.prepare('SELECT * FROM agent_session_past_conversations').all()
          )
    const before = await table()

    const store = await openStore()
    expect(store.listRecords()).toHaveLength(2)
    const switched = await switchTo(store, 'chat-switched', 'codex')
    expect(switched).not.toHaveProperty('pastConversations')
    expect(await deleteOrcaChat(deleteRuntime, 'chat-deleted')).toEqual({ outcome: 'deleted' })

    for (const at of [store, await restarted()]) {
      expect(at.listRecords()).toHaveLength(1)
      expect(at.getRecord('chat-switched')?.provider).toBe('codex')
      expect(at.getRecord('chat-switched')).not.toHaveProperty('pastConversations')
    }
    await closeTestAgentSessionRecordStores()
    expect(await table()).toEqual(before)
  })

  it('folds an old row into its chat, or keeps how its own file looks when it is alone', async () => {
    await storeOf(
      releasedChat('chat-one', 'codex', ['x-1'], { pastConversations: claudePast('c-1') })
    )
    const row = { ...claudeRow('c-1'), model: 'opus', updatedAt: '2026-01-01T00:00:00.000Z' }
    const active = historySession({
      id: 'local:codex:x-1',
      agent: 'codex',
      sessionId: 'x-1',
      filePath: '/x/x-1.jsonl'
    })
    expect(listed(row, active).map(({ sessionId }) => sessionId)).toEqual(['x-1'])
    expect(listed(row)).toEqual([
      {
        ...row,
        accountHome: undefined,
        accountWslDistro: null,
        structuredSession: { sessionId: 'chat-one', workspaceId: 'workspace-1', agent: 'codex' }
      }
    ])

    // A resume typed in a terminal checks active links only; History's own never starts a second writer.
    expect(resumeCommandOwners(parseResumeInvocations('claude --resume c-1'))).toEqual([])
    const resume = { executionHostId: 'local', codexHome: null, agent: 'claude' } as const
    for (const sessionId of ['c-1', 'some-other-id']) {
      expect(() =>
        assertLegacyAiVaultResumeAllowed({ ...resume, sessionId, filePath: row.filePath })
      ).toThrow('agent_session_ownership_unknown')
    }
  })

  it('refuses to copy a conversation the chat has left to a new CLI', async () => {
    await storeOf(
      releasedChat('chat-one', 'claude', ['c-now'], {
        pastConversations: [{ provider: 'opencode', nativeId: 'oc-left' }]
      })
    )
    const row = { agent: 'opencode', sessionId: 'oc-left', filePath: '' } as const
    await expect(
      copyStructuredChatConversation({
        ...row,
        executionHostId: 'local',
        codexHome: null,
        fork: true
      })
    ).rejects.toThrow('This chat cannot be copied to a new CLI.')
  })

  it("finds a chat's name by its active conversations, or by its latest past one when it has none", async () => {
    await storeOf(
      releasedChat('alpha-active', 'codex', ['x-1'], {
        conversationName: 'Alpha',
        pastConversations: claudePast('c-hidden')
      }),
      releasedChat('alpha-cleared', 'claude', [], {
        conversationName: 'Alpha',
        pastConversations: claudePast('c-older', 'c-latest')
      }),
      releasedChat('alpha-shared', 'claude', [], {
        conversationName: 'Alpha',
        pastConversations: claudePast('c-only', 'c-shared')
      }),
      releasedChat('beta-chat', 'claude', ['c-shared'], { conversationName: 'Beta' })
    )
    expect(namedRows('Alpha')).toEqual([
      'codex:x-1',
      'claude:c-latest',
      'codex:alpha-active',
      'claude:alpha-cleared',
      'claude:alpha-shared'
    ])
  })

  it('gives a shared conversation to its active chat, and hides it only with its last chat', async () => {
    await storeOf(
      releasedChat('past-first', 'codex', ['x-1'], {
        pastConversations: claudePast('shared-1', 'only-1')
      }),
      releasedChat('active-second', 'claude', ['shared-1']),
      releasedChat('active-first', 'claude', ['shared-2']),
      releasedChat('past-second', 'codex', ['x-2'], {
        pastConversations: claudePast('shared-2', 'only-2')
      })
    )
    expect(opened('shared-1', 'shared-2')).toEqual([
      'shared-1:active-second',
      'shared-2:active-first'
    ])
    const row = { agent: 'claude', sessionId: 'shared-1', filePath: '' } as const
    expect(findResumeOwnership(row)?.sessionId).toBe('active-second')

    const remaining = async (chatId: string, ...ids: string[]) => {
      expect(await deleteOrcaChat(deleteRuntime, chatId)).toEqual({ outcome: 'deleted' })
      return opened(...ids)
    }
    expect(await remaining('past-first', 'only-1', 'shared-1')).toEqual(['shared-1:active-second'])
    expect(await remaining('active-second', 'only-1', 'shared-1')).toEqual([])
    expect(await remaining('active-first', 'shared-2')).toEqual(['shared-2:past-second'])
    expect(await remaining('past-second', 'shared-2', 'only-2')).toEqual([])
  })

  it('hides a conversation two chats shared once both are deleted at the same time', async () => {
    const store = await storeOf(
      releasedChat('leaver-a', 'codex', ['x-a'], { pastConversations: claudePast('shared') }),
      releasedChat('leaver-b', 'claude', ['shared'])
    )
    expect(
      await Promise.all(['leaver-a', 'leaver-b'].map((id) => deleteOrcaChat(deleteRuntime, id)))
    ).toEqual([{ outcome: 'deleted' }, { outcome: 'deleted' }])
    for (const at of [store, await restarted()]) {
      const shared = { provider: 'claude', providerSessionId: 'shared' }
      expect(at.deletedChats.hasConversation(shared)).toBe(true)
    }
  })

  it('settles a chat with past links, and every other chat, after a crash', async () => {
    let otherProbes = 0
    const rig = await createQueuedMessageTestRig({
      restartable: true,
      probeOwner: async ({ sessionId }) =>
        sessionId === 'chat-other' && otherProbes++ === 0
          ? { outcome: 'indeterminate', reason: 'first look' }
          : { outcome: 'pid-absent' }
    })
    try {
      const attach = rig.envelope({}, 'agentSession.attach', hostTestOperationId(), 'chat-other')
      const other = hostTestAttachParams(null, {
        envelope: { ...attach, expectedRuntimeFence: null },
        providerHandle: { kind: 'codex', threadId: 'x-other' }
      })
      expect(await rig.host.attach(QUEUED_RIG_CALLER, other)).toMatchObject({ ok: true })
      await withTestAgentSessionDatabase(rig.root, (db) =>
        writeAgentSessionPastConversations(db, [[HOST_TEST_SESSION, claudePast('c-1')]], [])
      )
      await rig.crashRestartHostFromDisk()
      const chat = (id = HOST_TEST_SESSION) => rig.store.getRecord(id)!
      expect(chat()).toMatchObject({ lease: { unreconciled: true, claimStatus: 'live' } })
      await rig.host.tabs.seedSessionTabs([HOST_TEST_SESSION, 'chat-other'])
      const settled = { unreconciled: false, claimStatus: 'released', handoffStage: null }
      expect(chat('chat-other').lease).toMatchObject(settled)
      expect(chat()).toMatchObject({ lease: settled, pastConversations: claudePast('c-1') })
      const sent = rig.send('Still there?', undefined, { fence: chat().lease.runtimeFence })
      expect(await sent.result).toMatchObject({ ok: true })
      await eventually(() => expect(rig.dispatch).toHaveBeenCalledOnce())
    } finally {
      await rig.dispose()
    }
  })
})
