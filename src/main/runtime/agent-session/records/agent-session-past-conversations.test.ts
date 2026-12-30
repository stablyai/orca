import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment
} from '#shared/app-lifecycle/app-environment'
import { initOrcaProfilePaths } from '../../../orca-profiles/profile-storage-paths'
import { prepareStructuredChatCliFork } from '../../../ai-vault/structured-sessions/structured-chat-cli-fork'
import { prepareAiVaultSessionResume } from '../../../ipc/ai-vault/ai-vault-resume'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { AI_VAULT_METHODS } from '../../rpc/methods/history/ai-vault'
import { noClientBrowserPages } from '../../rpc/testing/no-client-browser-pages.test-fixtures'
import { historyRowOwnershipLookup } from '../../../ai-vault/structured-sessions/history-row-ownership-lookup'
import {
  assertLegacyAiVaultResumeAllowed,
  findResumeOwnership,
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSessions
} from '../../../ai-vault/structured-sessions/structured-session-ownership'
import { historySession } from '../../../ai-vault/structured-sessions/structured-session-ownership.test-support'
import { runJournalTransaction } from '../../../native-chat/agent-session-journal/database/journal-database'
import { journalDomainDatabasePath } from '../../../native-chat/agent-session-journal/database/journal-host-database'
import { applyJournalWriterStoreEffect } from '../../../native-chat/agent-session-journal/writing/journal-writer-store-effect'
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

  it('drops the links of a deleted chat, here or by an older build, and no others', async () => {
    const records = ['deleted-by-older', 'chat-unreadable', 'chat-kept', 'chat-deleted'].map((id) =>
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
      'chat-kept:c-chat-kept',
      'chat-deleted:c-chat-deleted'
    ])
    expect(await deleteOrcaChat(deleteRuntime, 'chat-deleted')).toEqual({ outcome: 'deleted' })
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

  it('never lets History start a second writer on a conversation a chat has left', async () => {
    await storeOf(
      releasedChat('chat-one', 'codex', ['x-1'], { pastConversations: claudePast('c-1') })
    )
    for (const sessionId of ['c-1', 'some-other-id']) {
      expect(() =>
        assertLegacyAiVaultResumeAllowed({
          executionHostId: 'local',
          codexHome: null,
          agent: 'claude',
          sessionId,
          filePath: '/c/c-1.jsonl'
        })
      ).toThrow('agent_session_ownership_unknown')
    }
  })

  it('never lets a direct call copy a bot or worker chat, whose terminal would show its hidden instructions', async () => {
    const store = await storeOf(
      releasedChat('chat-bot', 'claude', ['b-1']),
      releasedChat('chat-mine', 'claude', ['m-1'])
    )
    attachStoreHost(store, { isWorkerChat: ({ sessionId }) => sessionId === 'chat-bot' })
    const copy = (sessionId: string) => () =>
      assertLegacyAiVaultResumeAllowed({
        executionHostId: 'local',
        codexHome: null,
        agent: 'claude',
        sessionId,
        filePath: `/c/${sessionId}.jsonl`,
        fork: true
      })
    expect(copy('b-1')).toThrow('This chat cannot be copied to a new CLI.')
    expect(copy('m-1')).not.toThrow()
  })

  it('refuses a copy when its chat becomes a worker while the copy is prepared', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-copy-'))
    try {
      await mkdir(join(home, 'projects', '-w'), { recursive: true })
      await writeFile(join(home, 'projects', '-w', 'm-1.jsonl'), '{"sessionId":"m-1","cwd":"/w"}\n')
      const store = await storeOf(
        releasedChat('chat-mine', 'claude', ['m-1'], {
          accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: home }
        })
      )
      let worker = false
      let workerFrom: 'reading' | 'preparing' | null = null
      attachStoreHost(
        store,
        { isWorkerChat: () => worker, resolveWorkspacePath: async () => '/w' },
        {
          savedContent: async () => {
            worker = workerFrom === 'reading'
            return 'content'
          }
        }
      )
      const { workspaceId } = store.getRecord('chat-mine')!.location
      const prepared: (string | undefined)[] = []
      const copy = () =>
        prepareStructuredChatCliFork(
          { sourceChat: { sessionId: 'chat-mine', workspaceId }, fork: true },
          async (args) => {
            prepared.push(args.sessionId)
            worker = workerFrom === 'preparing'
            return { useRealCodexHome: false }
          }
        )
      await expect(copy()).resolves.toMatchObject({ cliForkSource: { sessionId: 'm-1' } })

      workerFrom = 'reading'
      await expect(copy()).rejects.toThrow('This chat cannot be copied to a new CLI.')
      expect(prepared).toEqual(['m-1'])

      worker = false
      workerFrom = 'preparing'
      await expect(copy()).rejects.toThrow('This chat cannot be copied to a new CLI.')
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('refuses legacy IPC and RPC forks when the chat becomes a worker during async preparation', async () => {
    const store = await storeOf(
      releasedChat('chat-mine', 'claude', ['m-1']),
      releasedChat('chat-opencode', 'claude', ['oc-1'], {
        provider: 'opencode',
        accountHome: { kind: 'opencode', locator: { kind: 'unmanaged' } },
        providerHandleChain: [
          {
            linkId: 'link-oc-0',
            origin: 'created',
            mintedAtFence: 2,
            observedAt: 1_700_000_000_000,
            handle: { transport: 'acp', agent: 'opencode', nativeId: 'oc-1' }
          }
        ]
      })
    )
    let worker = false
    attachStoreHost(store, {
      isWorkerChat: () => worker,
      adapter: {
        copyConversation: async () => {
          worker = true
          return { sessionId: 'oc-copy-1', filePath: '/c/oc-copy-1.json' }
        }
      }
    })

    const claudeArgs = {
      executionHostId: 'local' as const,
      codexHome: null,
      agent: 'claude' as const,
      sessionId: 'm-1',
      filePath: '/c/m-1.jsonl',
      fork: true
    }
    const opencodeArgs = {
      executionHostId: 'local' as const,
      codexHome: null,
      agent: 'opencode' as const,
      sessionId: 'oc-1',
      filePath: '/c/oc-1.json',
      fork: true
    }

    // IPC standard preparation path
    worker = false
    await expect(
      prepareAiVaultSessionResume(claudeArgs, {
        prepareSessionResume: async () => {
          worker = true
          return { useRealCodexHome: false }
        }
      })
    ).rejects.toThrow('This chat cannot be copied to a new CLI.')

    // IPC adapter-copy path (opencode)
    worker = false
    await expect(prepareAiVaultSessionResume(opencodeArgs, {})).rejects.toThrow(
      'This chat cannot be copied to a new CLI.'
    )

    // RPC dispatcher for both paths
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prepareSessionResume handler reads only these runtime members.
    const runtime = {
      parts: {
        host: { getRuntimeId: () => 'test-runtime' },
        browser: noClientBrowserPages,
        chatHost: { ensureStructuredAgentSessionHost: async () => {} }
      },
      prepareAiVaultSessionResume: async () => {
        worker = true
        return { useRealCodexHome: false }
      }
    } as unknown as ConstructorParameters<typeof RpcDispatcher>[0]['runtime']
    const dispatcher = new RpcDispatcher({ runtime, methods: AI_VAULT_METHODS })

    worker = false
    const rpcClaude = await dispatcher.dispatch({
      id: 'rpc-legacy-claude',
      authToken: 'tok',
      method: 'aiVault.prepareSessionResume',
      params: claudeArgs
    })
    expect(rpcClaude).toMatchObject({
      ok: false,
      error: { message: 'This chat cannot be copied to a new CLI.' }
    })

    worker = false
    const rpcOpenCode = await dispatcher.dispatch({
      id: 'rpc-legacy-opencode',
      authToken: 'tok',
      method: 'aiVault.prepareSessionResume',
      params: opencodeArgs
    })
    expect(rpcOpenCode).toMatchObject({
      ok: false,
      error: { message: 'This chat cannot be copied to a new CLI.' }
    })
  })

  it('refuses UNC-path legacy forks naming a native worker chat while allowing unowned WSL rows', async () => {
    const store = await storeOf(
      releasedChat('chat-opencode', 'claude', ['oc-1'], {
        provider: 'opencode',
        accountHome: { kind: 'opencode', locator: { kind: 'unmanaged' } },
        providerHandleChain: [
          {
            linkId: 'link-oc-0',
            origin: 'created',
            mintedAtFence: 2,
            observedAt: 1_700_000_000_000,
            handle: { transport: 'acp', agent: 'opencode', nativeId: 'oc-1' }
          }
        ]
      })
    )
    let worker = true
    let copyCalls = 0
    attachStoreHost(store, {
      isWorkerChat: () => worker,
      adapter: {
        copyConversation: async () => {
          copyCalls += 1
          worker = true
          return { sessionId: 'oc-copy-unc', filePath: '/c/oc-copy-unc.json' }
        }
      }
    })

    const spoofedUncArgs = {
      executionHostId: 'local' as const,
      codexHome: null,
      agent: 'opencode' as const,
      sessionId: 'oc-1',
      filePath: '\\\\wsl$\\Ubuntu\\tmp\\oc-1.json',
      fork: true
    }
    const genuineWslArgs = {
      executionHostId: 'local' as const,
      codexHome: null,
      agent: 'claude' as const,
      sessionId: 'wsl-only-session',
      filePath: '\\\\wsl$\\Ubuntu\\home\\dev\\.claude\\projects\\-w\\wsl-only-session.jsonl',
      fork: true
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prepareSessionResume handler reads only these runtime members.
    const runtime = {
      parts: {
        host: { getRuntimeId: () => 'test-runtime' },
        browser: noClientBrowserPages,
        chatHost: { ensureStructuredAgentSessionHost: async () => {} }
      },
      prepareAiVaultSessionResume: async () => ({ useRealCodexHome: false })
    } as unknown as ConstructorParameters<typeof RpcDispatcher>[0]['runtime']
    const dispatcher = new RpcDispatcher({ runtime, methods: AI_VAULT_METHODS })

    // Already a worker: refused before adapter copy over both IPC and RPC.
    worker = true
    copyCalls = 0
    await expect(prepareAiVaultSessionResume(spoofedUncArgs, {})).rejects.toThrow(
      'This chat cannot be copied to a new CLI.'
    )
    const rpcBefore = await dispatcher.dispatch({
      id: 'rpc-unc-before',
      authToken: 'tok',
      method: 'aiVault.prepareSessionResume',
      params: spoofedUncArgs
    })
    expect(rpcBefore).toMatchObject({
      ok: false,
      error: { message: 'This chat cannot be copied to a new CLI.' }
    })
    expect(copyCalls).toBe(0)

    // Becomes a worker mid-copy: refused after adapter copy over both IPC and RPC.
    worker = false
    await expect(prepareAiVaultSessionResume(spoofedUncArgs, {})).rejects.toThrow(
      'This chat cannot be copied to a new CLI.'
    )
    worker = false
    const rpcDuring = await dispatcher.dispatch({
      id: 'rpc-unc-during',
      authToken: 'tok',
      method: 'aiVault.prepareSessionResume',
      params: spoofedUncArgs
    })
    expect(rpcDuring).toMatchObject({
      ok: false,
      error: { message: 'This chat cannot be copied to a new CLI.' }
    })

    // Genuine WSL row with no native owner remains allowed over both IPC and RPC.
    worker = true
    await expect(
      prepareAiVaultSessionResume(genuineWslArgs, {
        prepareSessionResume: async () => ({ useRealCodexHome: false })
      })
    ).resolves.toEqual({ useRealCodexHome: false })
    const rpcWsl = await dispatcher.dispatch({
      id: 'rpc-genuine-wsl',
      authToken: 'tok',
      method: 'aiVault.prepareSessionResume',
      params: genuineWslArgs
    })
    expect(rpcWsl).toMatchObject({ ok: true, result: { useRealCodexHome: false } })
  })

  it('installs the chat host before evaluating UNC-path legacy forks on a cold host while allowing unowned WSL rows', async () => {
    const store = await storeOf(releasedChat('chat-mine', 'claude', ['m-1']))
    const prevEnv = hasAppEnvironment() ? getAppEnvironment() : null
    setAppEnvironment({
      getPath: () => dir,
      getAppPath: () => dir,
      getVersion: () => '0.0.0',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    initOrcaProfilePaths()

    const spoofedUncArgs = {
      executionHostId: 'local' as const,
      codexHome: null,
      agent: 'claude' as const,
      sessionId: 'm-1',
      filePath: '\\\\wsl$\\Ubuntu\\tmp\\m-1.jsonl',
      fork: true
    }
    const genuineWslArgs = {
      executionHostId: 'local' as const,
      codexHome: null,
      agent: 'claude' as const,
      sessionId: 'wsl-only-cold',
      filePath: '\\\\wsl$\\Ubuntu\\home\\dev\\.claude\\projects\\-w\\wsl-only-cold.jsonl',
      fork: true
    }

    try {
      // Cold host over IPC: ensureStructuredSessionOwnership must run and refuse the native worker.
      setStructuredAgentSessionHost(null)
      let ipcEnsures = 0
      await expect(
        prepareAiVaultSessionResume(spoofedUncArgs, {
          ensureStructuredSessionOwnership: async () => {
            ipcEnsures += 1
            attachStoreHost(store, { isWorkerChat: () => true })
          },
          prepareSessionResume: async () => ({ useRealCodexHome: false })
        })
      ).rejects.toThrow('This chat cannot be copied to a new CLI.')
      expect(ipcEnsures).toBe(1)

      // Cold host over IPC for a genuine unowned WSL row: still allowed.
      setStructuredAgentSessionHost(null)
      await expect(
        prepareAiVaultSessionResume(genuineWslArgs, {
          ensureStructuredSessionOwnership: async () => {
            attachStoreHost(store, { isWorkerChat: () => true })
          },
          prepareSessionResume: async () => ({ useRealCodexHome: false })
        })
      ).resolves.toEqual({ useRealCodexHome: false })

      // Cold host over RPC: ensureStructuredAgentSessionHost must run and refuse the native worker.
      setStructuredAgentSessionHost(null)
      let rpcEnsures = 0
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prepareSessionResume handler reads only these runtime members.
      const runtime = {
        parts: {
          host: { getRuntimeId: () => 'test-runtime' },
          browser: noClientBrowserPages,
          chatHost: {
            ensureStructuredAgentSessionHost: async () => {
              rpcEnsures += 1
              attachStoreHost(store, { isWorkerChat: () => true })
            }
          }
        },
        prepareAiVaultSessionResume: async () => ({ useRealCodexHome: false })
      } as unknown as ConstructorParameters<typeof RpcDispatcher>[0]['runtime']
      const dispatcher = new RpcDispatcher({ runtime, methods: AI_VAULT_METHODS })

      const rpcSpoofed = await dispatcher.dispatch({
        id: 'rpc-cold-unc-spoofed',
        authToken: 'tok',
        method: 'aiVault.prepareSessionResume',
        params: spoofedUncArgs
      })
      expect(rpcSpoofed).toMatchObject({
        ok: false,
        error: { message: 'This chat cannot be copied to a new CLI.' }
      })
      expect(rpcEnsures).toBe(1)

      // Cold host over RPC for a genuine unowned WSL row: still allowed.
      setStructuredAgentSessionHost(null)
      const rpcWsl = await dispatcher.dispatch({
        id: 'rpc-cold-unc-wsl',
        authToken: 'tok',
        method: 'aiVault.prepareSessionResume',
        params: genuineWslArgs
      })
      expect(rpcWsl).toMatchObject({ ok: true, result: { useRealCodexHome: false } })
    } finally {
      if (prevEnv) {
        setAppEnvironment(prevEnv)
        initOrcaProfilePaths()
      }
    }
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
