import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  isPersistedAgentSessionRecord,
  type AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  claudeProviderHandle,
  codexProviderHandle
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  decodePersistedAgentSessionRecord,
  encodeAgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  historyRowOwnershipLookup,
  resumeCommandOwners,
  parseResumeInvocations
} from '../../../ai-vault/structured-sessions/history-row-ownership-lookup'
import { historyRowsOfChatsNamed } from '../../../ai-vault/structured-sessions/structured-chat-name-search'
import { copyStructuredChatConversation } from '../../../ai-vault/structured-sessions/structured-chat-conversation-copy'
import {
  assertLegacyAiVaultResumeAllowed,
  findResumeOwnership,
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSearchResponse,
  projectStructuredAiVaultSessions
} from '../../../ai-vault/structured-sessions/structured-session-ownership'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { AiVaultSearchResponseSchema } from '../../../../shared/ai-vault/search/ai-vault-search-contract'
import type { AiVaultSearchResponse } from '../../../../shared/ai-vault/search/ai-vault-search-types'
import type Database from '../../../sqlite/sync-database'
import { filterAiVaultSessions } from '../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import { historySession } from '../../../ai-vault/structured-sessions/structured-session-ownership.test-support'
import { applyJournalWriterStoreEffect } from '../../../native-chat/agent-session-journal/journal-writer-store-effect'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { buildProviderSwitchHandoff } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff'
import { deleteOrcaChat } from '../../../native-chat/chat-deletion/orca-chat-delete'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  seedTestAgentSessionRecordStore,
  withTestAgentSessionDatabase
} from './agent-session-record-store-persistence.test-fixture'
import {
  closeTestAgentSessionDatabase,
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore
} from './agent-session-record-store-test-harness'
import { commitConversationClearRecord } from './agent-session-conversation-command-record'
import { commitAgentSessionProviderSwitch } from './agent-session-record-provider-switch'

const NOW = 1_700_000_000_000
const HOMES = {
  claude: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude-work' },
  codex: { variable: 'CODEX_HOME', path: '/home/dev/.codex-work' },
  gemini: { variable: 'GEMINI_CLI_HOME', path: '/home/dev/.gemini-work' },
  pi: { variable: 'PI_CODING_AGENT_DIR', path: '/home/dev/.pi-work' },
  opencode: { variable: 'XDG_DATA_HOME', path: '/home/dev/.opencode-work' }
} as const

const cleanup: (() => void)[] = []
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await closeTestAgentSessionRecordStores()
  cleanup.splice(0).forEach((fn) => fn())
})

const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-past-conv-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function releasedChat(
  sessionId: string,
  provider: keyof typeof HOMES,
  nativeIds: readonly string[],
  overrides: Partial<AgentSessionRecord> = {}
): AgentSessionRecord {
  const lease = agentSessionLeaseFixture({
    sessionId,
    claimStatus: 'released',
    runtimeFence: 2,
    ownerProcess: null,
    reservedSpawnToken: null,
    provenHandleLinkId: null,
    handoffStage: null,
    handoffOperationId: null,
    unreconciled: false
  })
  const base = agentSessionRecordFixture(lease)
  const handleFor = (nativeId: string) =>
    provider === 'claude'
      ? claudeProviderHandle(nativeId, null)
      : provider === 'codex'
        ? codexProviderHandle(nativeId)
        : { transport: `${provider}-acp`, agent: provider, nativeId }
  return {
    ...base,
    sessionId,
    provider,
    accountHome: HOMES[provider],
    providerHandleChain: nativeIds.map((nativeId, i) => ({
      linkId: `link-${sessionId}-${i}`,
      origin: i === 0 ? 'created' : 'resumed',
      mintedAtFence: 2,
      observedAt: NOW,
      handle: handleFor(nativeId)
    })),
    lease,
    ...overrides
  }
}

const switchCommand = (
  record: AgentSessionRecord,
  target: 'claude' | 'codex' | 'gemini',
  now = NOW
) =>
  ({
    kind: 'commit-provider-switch',
    commit: {
      provider: target,
      accountHome: HOMES[target],
      handoff: buildProviderSwitchHandoff({
        record,
        previousHandoff: undefined,
        fromProvider: record.provider,
        targetProvider: target,
        switchBoundaryOperationId: `sw-${target}-${now}`,
        now
      }),
      switchBoundaryOperationId: `sw-${target}-${now}`,
      now
    }
  }) as const

const clearMutation = (sessionId: string, operationId: string, fence = 2) =>
  ({
    kind: 'clear',
    clear: {
      sessionId,
      fence,
      command: {
        command: 'clear',
        phase: 'committed',
        state: 'completed',
        operationId,
        callerKey: 'caller-1'
      },
      now: NOW
    },
    operation: { callerKey: 'caller-1', operationId }
  }) as const

type Store = Awaited<ReturnType<typeof openTestAgentSessionRecordStore>>

function attachStoreHost(store: Store) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only these host members.
  setStructuredAgentSessionHost({
    deps: {
      store,
      adapter: { copyConversation: async () => ({ sessionId: 'copy-1' }) }
    },
    hasSession: () => false,
    isSessionTabVisible: () => false,
    serialize: (_id: string, work: () => unknown) => work(),
    mutations: { removeStatus: () => {} }
  } as never)
}

const savedRecord = (db: Database.Database, sessionId: string) =>
  JSON.parse(
    String(
      db
        .prepare('SELECT record_json FROM agent_session_records WHERE session_id = ?')
        .get(sessionId)?.record_json
    )
  )

const searchResults = ({
  agent,
  sessionId,
  title,
  filePath
}: Pick<AiVaultSession, 'agent' | 'sessionId' | 'title' | 'filePath'>): AiVaultSearchResponse => ({
  kind: 'results',
  hits: [
    {
      agent,
      sessionId,
      title,
      cwd: '/repo',
      branch: null,
      updatedAt: '2026-01-01T00:00:00.000Z',
      messageCount: 2,
      score: 1,
      source: { presence: 'present', filePath },
      evidence: { snippet: 'matched old text', role: 'user', timestamp: null }
    }
  ],
  page: { cursor: null, hasMore: false },
  generation: 1,
  truncated: { candidates: false, snippets: 0, query: false, freshness: false },
  durationMs: 1
})

const fakeRuntime = () =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteOrcaChat reads only these runtime members.
  ({
    ensureStructuredAgentSessionHost: async () => {},
    reconcileStructuredQuestionAttention: () => {},
    bots: { list: () => [] },
    chatTabPeople: () => [],
    getExistingOrchestrationDb: () => null
  }) as unknown as OrcaRuntimeService

describe('pastConversations commit rule, lookup, search, restart and delete', () => {
  it('retains conversations across switch, double switch, switch-before-send, /clear, repeat /clear, switch+/clear, Pi rewind and restart', async () => {
    const dir = tempDir()
    const piUuid = '019fd532-7c11-7a90-b6de-4e1a2c3d5f99'
    const piPath = `/home/dev/.pi/agent/sessions/2026-08-11T00-00-00-000Z_${piUuid}.jsonl`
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
        releasedChat('chat-switch', 'claude', ['sw-c1'], { conversationName: 'Switched Chat' }),
        releasedChat('chat-double', 'claude', ['dbl-c1']),
        releasedChat('chat-empty-switch', 'claude', []),
        releasedChat('chat-switch-nosend', 'claude', ['ns-c1']),
        releasedChat('chat-clear', 'claude', ['clr-c1']),
        releasedChat('chat-switch-clear', 'claude', ['sc-c1']),
        releasedChat('chat-pi-rewind', 'pi', [piPath], { rewind })
      ]
    })
    await withTestAgentSessionDatabase(dir, (db) => {
      db.prepare(
        "INSERT INTO journal_chat_state (session_id, workspace_id, epoch, last_sequence, last_activity_at) VALUES ('chat-pi-rewind', 'workspace-1', 'e1', 1, ?)"
      ).run(NOW)
    })

    const store = await openTestAgentSessionRecordStore(dir)

    // 1. Switch Claude -> Codex, send on Codex.
    await store.updateRecord('chat-switch', switchCommand(store.getRecord('chat-switch')!, 'codex'))
    expect(store.getRecord('chat-switch')?.pastConversations).toEqual([
      { provider: 'claude', nativeId: 'sw-c1' }
    ])

    // 2. Empty chat switches before any message -> no pastConversations created.
    await store.updateRecord(
      'chat-empty-switch',
      switchCommand(store.getRecord('chat-empty-switch')!, 'codex')
    )
    expect(store.getRecord('chat-empty-switch')?.pastConversations).toBeUndefined()

    // 3. Switch before sending on new agent, restorePrevious back to Claude, switch again -> no duplicate.
    await store.updateRecord(
      'chat-switch-nosend',
      switchCommand(store.getRecord('chat-switch-nosend')!, 'codex')
    )
    await store.updateRecord('chat-switch-nosend', {
      kind: 'commit-provider-switch',
      commit: { provider: 'claude', accountHome: HOMES.claude, restorePrevious: true, now: NOW + 1 }
    })
    await store.updateRecord(
      'chat-switch-nosend',
      switchCommand(store.getRecord('chat-switch-nosend')!, 'codex', NOW + 2)
    )
    expect(store.getRecord('chat-switch-nosend')?.pastConversations).toEqual([
      { provider: 'claude', nativeId: 'ns-c1' }
    ])

    // 4. First /clear, then immediate repeated /clear (empty chain).
    const clear1 = clearMutation('chat-clear', 'op-clr-1')
    await store.commitOperationReceipt(
      store.conversationReceipts.clear(() => clear1.clear, clear1.operation)
    )
    const clear2 = clearMutation('chat-clear', 'op-clr-2')
    await store.commitOperationReceipt(
      store.conversationReceipts.clear(() => clear2.clear, clear2.operation)
    )
    expect(store.getRecord('chat-clear')?.pastConversations).toEqual([
      { provider: 'claude', nativeId: 'clr-c1' }
    ])

    // 5. Switch then /clear.
    await store.updateRecord(
      'chat-switch-clear',
      switchCommand(store.getRecord('chat-switch-clear')!, 'codex')
    )
    const clearAfterSwitch = clearMutation('chat-switch-clear', 'op-sc-clr', 3)
    await store.commitOperationReceipt(
      store.conversationReceipts.clear(() => clearAfterSwitch.clear, clearAfterSwitch.operation)
    )
    expect(store.getRecord('chat-switch-clear')?.pastConversations).toEqual([
      { provider: 'claude', nativeId: 'sc-c1' }
    ])

    // Perform double switch, post-clear second send + clear, active codex handle on chat-switch, and Pi rewind via writer commits.
    await closeTestAgentSessionDatabase(dir)
    await withTestAgentSessionDatabase(dir, (db) => {
      // Give chat-switch an active Codex handle (simulating sending after switch).
      const switched = savedRecord(db, 'chat-switch')
      switched.providerHandleChain = [
        {
          linkId: 'link-codex-1',
          origin: 'created',
          mintedAtFence: switched.lease.runtimeFence,
          observedAt: NOW + 10,
          handle: { provider: 'codex', threadId: 'sw-x1' }
        }
      ]
      db.prepare('UPDATE agent_session_records SET record_json = ? WHERE session_id = ?').run(
        JSON.stringify(switched),
        'chat-switch'
      )

      // Double switch: Claude (dbl-c1) -> Codex (dbl-x1) -> Gemini.
      const dbl = releasedChat('chat-double', 'claude', ['dbl-c1'])
      applyJournalWriterStoreEffect(db, {
        kind: 'store',
        mutation: {
          input: { kind: 'record', sessionId: 'chat-double', command: switchCommand(dbl, 'codex') }
        }
      })
      const dblAfterFirst = savedRecord(db, 'chat-double')
      dblAfterFirst.providerHandleChain = [
        {
          linkId: 'link-dbl-x1',
          origin: 'created',
          mintedAtFence: dblAfterFirst.lease.runtimeFence,
          observedAt: NOW + 20,
          handle: { provider: 'codex', threadId: 'dbl-x1' }
        }
      ]
      db.prepare('UPDATE agent_session_records SET record_json = ? WHERE session_id = ?').run(
        JSON.stringify(dblAfterFirst),
        'chat-double'
      )
      applyJournalWriterStoreEffect(db, {
        kind: 'store',
        mutation: {
          input: {
            kind: 'record',
            sessionId: 'chat-double',
            command: switchCommand(
              releasedChat('chat-double', 'codex', ['dbl-x1'], {
                lease: { ...dbl.lease, runtimeFence: dblAfterFirst.lease.runtimeFence }
              }),
              'gemini',
              NOW + 30
            )
          }
        }
      })

      // Repeated /clear after a second conversation clr-c2 started.
      const cleared = savedRecord(db, 'chat-clear')
      cleared.providerHandleChain = [
        {
          linkId: 'link-clr-c2',
          origin: 'created',
          mintedAtFence: 2,
          observedAt: NOW + 40,
          handle: { provider: 'claude', sessionId: 'clr-c2', leafUuid: null }
        }
      ]
      db.prepare('UPDATE agent_session_records SET record_json = ? WHERE session_id = ?').run(
        JSON.stringify(cleared),
        'chat-clear'
      )
      applyJournalWriterStoreEffect(db, {
        kind: 'store',
        mutation: { input: clearMutation('chat-clear', 'op-clr-3') }
      })

      // Pi portable rewind.
      applyJournalWriterStoreEffect(db, {
        kind: 'store',
        mutation: {
          input: { kind: 'rewind-complete', sessionId: 'chat-pi-rewind', fence: 2, rewind }
        }
      })
    })

    // Restart: reopen store from disk and verify everything survived and resolves cleanly.
    const reopened = await openTestAgentSessionRecordStore(dir)
    expect(reopened.getRecord('chat-double')?.pastConversations).toEqual([
      { provider: 'claude', nativeId: 'dbl-c1' },
      { provider: 'codex', nativeId: 'dbl-x1' }
    ])
    expect(reopened.getRecord('chat-clear')?.pastConversations).toEqual([
      { provider: 'claude', nativeId: 'clr-c1' },
      { provider: 'claude', nativeId: 'clr-c2' }
    ])
    expect(reopened.getRecord('chat-pi-rewind')?.pastConversations).toEqual([
      { provider: 'pi', nativeId: piPath }
    ])

    attachStoreHost(reopened)
    const lookup = historyRowOwnershipLookup()!
    expect(lookup({ agent: 'claude', sessionId: 'sw-c1' })).toMatchObject({
      sessionId: 'chat-switch',
      chatNow: { provider: 'codex' },
      role: 'past'
    })
    expect(lookup({ agent: 'claude', sessionId: 'dbl-c1' })?.sessionId).toBe('chat-double')
    expect(lookup({ agent: 'codex', sessionId: 'dbl-x1' })?.sessionId).toBe('chat-double')
    expect(lookup({ agent: 'claude', sessionId: 'ns-c1' })?.sessionId).toBe('chat-switch-nosend')
    expect(lookup({ agent: 'claude', sessionId: 'clr-c1' })?.sessionId).toBe('chat-clear')
    expect(lookup({ agent: 'claude', sessionId: 'clr-c2' })?.sessionId).toBe('chat-clear')
    expect(lookup({ agent: 'claude', sessionId: 'sc-c1' })?.sessionId).toBe('chat-switch-clear')
    expect(lookup({ agent: 'pi', sessionId: piUuid })?.sessionId).toBe('chat-pi-rewind')

    // History folds pre-switch row (sw-c1) into its chat's active Codex row (sw-x1).
    const listed = projectStructuredAiVaultSessions(
      {
        sessions: [
          historySession({
            id: 'local:claude:sw-c1',
            agent: 'claude',
            sessionId: 'sw-c1',
            filePath: '/c/sw-c1.jsonl'
          }),
          historySession({
            id: 'local:codex:sw-x1',
            agent: 'codex',
            sessionId: 'sw-x1',
            filePath: '/x/sw-x1.jsonl'
          }),
          historySession({
            id: 'local:claude:ns-c1',
            agent: 'claude',
            sessionId: 'ns-c1',
            filePath: '/c/ns-c1.jsonl'
          })
        ],
        issues: [],
        scannedAt: '2026-08-11T00:00:00.000Z'
      },
      OPENS_EVERY_STRUCTURED_CHAT
    )
    expect(listed.sessions.map((s) => [s.sessionId, s.structuredSession?.sessionId])).toEqual([
      ['sw-x1', 'chat-switch'],
      ['ns-c1', 'chat-switch-nosend']
    ])
    // Past row omits accountHome so the new agent's account is never misattributed to the old row.
    expect(listed.sessions[1]?.accountHome).toBeUndefined()

    // Search hitting only the pre-switch Claude transcript resolves to the switched chat.
    const search = projectStructuredAiVaultSearchResponse(
      searchResults({
        agent: 'claude',
        sessionId: 'sw-c1',
        title: 'Old text',
        filePath: '/c/sw-c1.jsonl'
      }),
      OPENS_EVERY_STRUCTURED_CHAT
    )
    expect(search.kind === 'results' && search.hits[0]?.structuredSession?.sessionId).toBe(
      'chat-switch'
    )

    // Chat name search includes past conversations too.
    expect(
      historyRowsOfChatsNamed('Switched Chat').map((r) => `${r.agent}:${r.sessionId}`)
    ).toContain('claude:sw-c1')

    // Terminal resume command check (`claude --resume sw-c1` by hand) stays active-only.
    expect(resumeCommandOwners(parseResumeInvocations('claude --resume sw-c1'))).toEqual([])

    // Legacy History resume refuses a terminal writer for a past conversation, named by id or only by its file.
    const row = { executionHostId: 'local', codexHome: null, agent: 'claude', fork: false } as const
    for (const sessionId of ['sw-c1', 'some-other-id']) {
      expect(() =>
        assertLegacyAiVaultResumeAllowed({ ...row, sessionId, filePath: '/c/sw-c1.jsonl' })
      ).toThrow('agent_session_ownership_unknown')
    }
  })

  it('refuses to copy a conversation the chat has left to a new CLI', async () => {
    const dir = tempDir()
    await seedTestAgentSessionRecordStore(dir, {
      records: [
        releasedChat('chat-left-opencode', 'claude', ['c-now'], {
          pastConversations: [{ provider: 'opencode', nativeId: 'oc-left' }]
        })
      ]
    })
    attachStoreHost(await openTestAgentSessionRecordStore(dir))
    const copy = {
      executionHostId: 'local',
      codexHome: null,
      agent: 'opencode',
      sessionId: 'oc-left',
      filePath: '',
      fork: true
    } as const
    expect(findResumeOwnership(copy)).toMatchObject({ sessionId: 'chat-left-opencode' })
    await expect(copyStructuredChatConversation(copy)).rejects.toThrow(
      'This chat cannot be copied to a new CLI.'
    )
  })

  it('hides a conversation two chats shared once both are deleted at the same time', async () => {
    const dir = tempDir()
    await seedTestAgentSessionRecordStore(dir, {
      records: [
        releasedChat('chat-leaver-a', 'codex', ['x-a'], {
          pastConversations: [
            { provider: 'claude', nativeId: 'shared-1' },
            { provider: 'claude', nativeId: 'prior' }
          ]
        }),
        releasedChat('chat-leaver-b', 'claude', ['shared-1'])
      ]
    })
    const store = await openTestAgentSessionRecordStore(dir)
    attachStoreHost(store)
    const runtime = fakeRuntime()

    expect(
      await Promise.all([
        deleteOrcaChat(runtime, 'chat-leaver-a'),
        deleteOrcaChat(runtime, 'chat-leaver-b')
      ])
    ).toEqual([{ outcome: 'deleted' }, { outcome: 'deleted' }])

    const shared = { provider: 'claude', providerSessionId: 'shared-1' }
    expect(store.deletedChats.hasConversation(shared)).toBe(true)
    await closeTestAgentSessionRecordStores()
    const reopened = await openTestAgentSessionRecordStore(dir)
    expect(reopened.deletedChats.hasConversation(shared)).toBe(true)
  })

  it('offers under a chat name only rows that open that chat, one per chat before any second', async () => {
    const dir = tempDir()
    await seedTestAgentSessionRecordStore(dir, {
      records: [
        releasedChat('chat-alpha', 'codex', ['x-alpha'], {
          conversationName: 'UniqueAlpha',
          pastConversations: [
            { provider: 'claude', nativeId: 'shared-1' },
            { provider: 'claude', nativeId: 'only-alpha' }
          ]
        }),
        releasedChat('chat-beta', 'claude', ['shared-1'], { conversationName: 'DifferentBeta' }),
        releasedChat('chat-alpha-two', 'claude', ['c-two'], { conversationName: 'UniqueAlpha two' })
      ]
    })
    attachStoreHost(await openTestAgentSessionRecordStore(dir))

    expect(
      historyRowsOfChatsNamed('UniqueAlpha').map(({ agent, sessionId }) => `${agent}:${sessionId}`)
    ).toEqual([
      'codex:x-alpha',
      'claude:c-two',
      'codex:chat-alpha',
      'claude:chat-alpha-two',
      'claude:only-alpha'
    ])
  })

  it("shows a past-only row as the chat's current agent and last turn, keeping the file's identity", async () => {
    const dir = tempDir()
    await seedTestAgentSessionRecordStore(dir, {
      records: [
        releasedChat('chat-now-codex', 'codex', ['x-now'], {
          pastConversations: [{ provider: 'gemini', nativeId: 'g-old' }],
          lastTurn: { state: 'settled', at: Date.parse('2026-12-20T10:00:00.000Z') }
        })
      ]
    })
    attachStoreHost(await openTestAgentSessionRecordStore(dir))
    const file = historySession({
      id: 'local:gemini:g-old',
      agent: 'gemini',
      sessionId: 'g-old',
      title: 'Old Gemini title',
      model: 'gemini-pro',
      filePath: '/g/g-old.json',
      updatedAt: '2026-01-01T00:00:00.000Z'
    })
    const shown = {
      agent: 'gemini',
      sessionId: 'g-old',
      title: 'Codex Chat',
      updatedAt: '2026-12-20T10:00:00.000Z',
      structuredSession: { sessionId: 'chat-now-codex', agent: 'codex' }
    }

    const listed = projectStructuredAiVaultSessions(
      { sessions: [file], issues: [], scannedAt: '2026-12-21T00:00:00.000Z' },
      OPENS_EVERY_STRUCTURED_CHAT
    )
    expect(listed.sessions).toMatchObject([{ ...shown, filePath: '/g/g-old.json', model: null }])
    const filters = {
      query: '',
      scope: 'all',
      sort: 'updated',
      activeWorktreePaths: [],
      hideEmptySessions: false
    } as const
    expect(filterAiVaultSessions(listed.sessions, { ...filters, agents: ['codex'] })).toHaveLength(
      1
    )
    expect(filterAiVaultSessions(listed.sessions, { ...filters, agents: ['gemini'] })).toEqual([])

    // Parsed as a client receives it.
    const searched = AiVaultSearchResponseSchema.parse(
      projectStructuredAiVaultSearchResponse(searchResults(file), OPENS_EVERY_STRUCTURED_CHAT)
    )
    expect(searched).toMatchObject({ hits: [shown] })
  })

  it('prefers an active owner over a past owner and handles shared-conversation Delete both ways round', async () => {
    const dir = tempDir()
    await seedTestAgentSessionRecordStore(dir, {
      records: [
        // Order A: past owner precedes active owner in listing order.
        releasedChat('chat-past-first', 'codex', ['x-pf'], {
          pastConversations: [
            { provider: 'claude', nativeId: 'shared-1' },
            { provider: 'claude', nativeId: 'only-pf' }
          ]
        }),
        releasedChat('chat-active-second', 'claude', ['shared-1']),
        // Order B: active owner precedes past owner in listing order.
        releasedChat('chat-active-first', 'claude', ['shared-2']),
        releasedChat('chat-past-second', 'codex', ['x-ps'], {
          pastConversations: [
            { provider: 'claude', nativeId: 'shared-2' },
            { provider: 'claude', nativeId: 'only-ps' }
          ]
        }),
        // Pre-/clear conversation owned only by one chat.
        releasedChat('chat-cleared-only', 'claude', [], {
          pastConversations: [{ provider: 'claude', nativeId: 'cleared-only-1' }]
        })
      ]
    })

    const store = await openTestAgentSessionRecordStore(dir)
    attachStoreHost(store)

    // Active beats past regardless of listing order.
    const lookup = historyRowOwnershipLookup()!
    expect(lookup({ agent: 'claude', sessionId: 'shared-1' })).toMatchObject({
      sessionId: 'chat-active-second',
      role: 'head'
    })
    expect(lookup({ agent: 'claude', sessionId: 'shared-2' })).toMatchObject({
      sessionId: 'chat-active-first',
      role: 'head'
    })
    expect(
      findResumeOwnership({ agent: 'claude', sessionId: 'shared-1', filePath: '' })?.sessionId
    ).toBe('chat-active-second')

    const visibleIds = (ids: readonly string[]) =>
      projectStructuredAiVaultSessions(
        {
          sessions: ids.map((id) =>
            historySession({
              id: `local:claude:${id}`,
              agent: 'claude',
              sessionId: id,
              filePath: `/c/${id}.jsonl`
            })
          ),
          issues: [],
          scannedAt: '2026-08-11T00:00:00.000Z'
        },
        OPENS_EVERY_STRUCTURED_CHAT
      ).sessions.map((s) => `${s.sessionId}:${s.structuredSession?.sessionId ?? 'none'}`)

    const runtime = fakeRuntime()

    // Order A: delete past owner first -> only-pf hidden, shared-1 stays with active owner.
    expect(await deleteOrcaChat(runtime, 'chat-past-first')).toEqual({ outcome: 'deleted' })
    expect(visibleIds(['only-pf', 'shared-1'])).toEqual(['shared-1:chat-active-second'])
    // Delete surviving active owner -> shared-1 now hidden too.
    expect(await deleteOrcaChat(runtime, 'chat-active-second')).toEqual({ outcome: 'deleted' })
    expect(visibleIds(['only-pf', 'shared-1'])).toEqual([])

    // Order B: delete active owner first -> shared-2 stays visible and owned by surviving past owner.
    expect(await deleteOrcaChat(runtime, 'chat-active-first')).toEqual({ outcome: 'deleted' })
    expect(visibleIds(['shared-2'])).toEqual(['shared-2:chat-past-second'])
    // Delete surviving past owner -> shared-2 and only-ps now hidden too.
    expect(await deleteOrcaChat(runtime, 'chat-past-second')).toEqual({ outcome: 'deleted' })
    expect(visibleIds(['shared-2', 'only-ps'])).toEqual([])

    // Deleting a chat after /clear hides its past conversations too.
    expect(await deleteOrcaChat(runtime, 'chat-cleared-only')).toEqual({ outcome: 'deleted' })
    expect(visibleIds(['cleared-only-1'])).toEqual([])
  })

  it('keeps pastConversations through a save, switch and /clear, and drops malformed values safely', () => {
    const record = releasedChat('chat-downgrade', 'claude', ['c-live'], {
      pastConversations: [{ provider: 'codex', nativeId: 'x-old' }]
    })
    const persisted: unknown = JSON.parse(JSON.stringify(encodeAgentSessionRecord(record)))
    expect(isPersistedAgentSessionRecord(persisted)).toBe(true)
    if (!isPersistedAgentSessionRecord(persisted)) {
      throw new Error('expected persisted record to be readable')
    }

    const { record: decoded, normalized } = decodePersistedAgentSessionRecord(persisted)
    expect(normalized).toBe(false)
    expect(decoded.pastConversations).toEqual([{ provider: 'codex', nativeId: 'x-old' }])

    const switched = commitAgentSessionProviderSwitch(decoded, {
      provider: 'codex',
      accountHome: HOMES.codex,
      now: NOW + 1
    })
    expect(switched.pastConversations).toEqual([{ provider: 'codex', nativeId: 'x-old' }])

    const state = {
      records: new Map([[decoded.sessionId, decoded]]),
      operations: new Map(),
      retiredClaimKeys: [],
      unreadableRecords: new Map(),
      sessionTabs: null
    }
    commitConversationClearRecord(state, clearMutation(decoded.sessionId, 'op-down-clr').clear)
    expect(state.records.get(decoded.sessionId)?.pastConversations).toEqual([
      { provider: 'codex', nativeId: 'x-old' }
    ])

    // Malformed entries do not brick the record; valid ones survive.
    const damaged = {
      ...persisted,
      pastConversations: [{ provider: 'claude', nativeId: 'ok-1' }, { provider: 123 }, null]
    }
    if (!isPersistedAgentSessionRecord(damaged)) {
      throw new Error('expected the damaged list to leave the record readable')
    }
    const repaired = decodePersistedAgentSessionRecord(damaged)
    expect(repaired.normalized).toBe(true)
    expect(repaired.record.pastConversations).toEqual([{ provider: 'claude', nativeId: 'ok-1' }])
  })
})
