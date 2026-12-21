import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AiVaultSearchResponse } from '../../../shared/ai-vault/search/ai-vault-search-types'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { buildProviderSwitchHandoff } from '../../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff'
import {
  closeTestAgentSessionDatabase,
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import {
  seedTestAgentSessionRecordStore,
  withTestAgentSessionDatabase
} from '../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { requireUnownedStructuredAgentSessionAdoption } from '../../runtime/agent-session/ownership/structured-agent-session-create-adoption'
import { deleteOrcaChat } from '../../native-chat/chat-deletion/orca-chat-delete'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { copyStructuredChatConversation } from './structured-chat-conversation-copy'
import { historyRowsOfChatsNamed } from './structured-chat-name-search'
import {
  assertLegacyAiVaultResumeAllowed,
  assertLegacyAiVaultResumeCommandAllowed,
  findResumeOwnership,
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSearchResponse,
  projectStructuredAiVaultSessions
} from './structured-session-ownership'
import { historySession, listResult } from './structured-session-ownership.test-support'

const NOW = 1_800_000_000_000
const CLAUDE_HOME = { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude-orig' } as const
const CODEX_HOME = { variable: 'CODEX_HOME', path: '/home/dev/.codex-switched' } as const
const OPENCODE_HOME = { kind: 'opencode', locator: { kind: 'unmanaged' } } as const

const cleanup: (() => void)[] = []
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await closeTestAgentSessionRecordStores()
  for (const fn of cleanup.splice(0).toReversed()) {
    fn()
  }
})

function releasedChat(
  sessionId: string,
  provider: string,
  nativeId: string,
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
  const handle =
    provider === 'claude'
      ? claudeProviderHandle(nativeId, null)
      : ({ transport: 'acp', agent: provider, nativeId } as const)
  return {
    ...agentSessionRecordFixture(lease),
    sessionId,
    provider,
    accountHome: provider === 'claude' ? CLAUDE_HOME : OPENCODE_HOME,
    providerHandleChain: [
      {
        linkId: `${sessionId}-l0`,
        handle,
        origin: 'created',
        mintedAtFence: 1,
        observedAt: NOW - 1000
      }
    ],
    lease,
    createdAt: NOW - 100_000,
    updatedAt: NOW - 50_000,
    ...overrides
  }
}

describe('displaced ownership projection, search, terminal guards, copy, and explicit deletion', () => {
  it('reopens switched live chats with current opener/label, captured home, name search, terminal protection, original-account copy, and explicit delete', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-displaced-proj-'))
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
    const switchedClaudeId = 'claude-before-switch'
    const switchedOpencodeId = 'opencode-before-switch'

    await seedTestAgentSessionRecordStore(dir, {
      records: [
        releasedChat('chat-switched', 'claude', switchedClaudeId, {
          conversationName: 'Release checklist',
          acquiredAccount: { hostId: 'local', recipe: { home: '/home/dev/.claude-acquired-skip' } }
        }),
        releasedChat('chat-opencode-switch', 'opencode', switchedOpencodeId, {
          conversationName: 'OpenCode fork source'
        })
      ]
    })
    const store = await openTestAgentSessionRecordStore(dir)
    for (const [id, from, opId] of [
      ['chat-switched', 'claude', 'sw-proj-1'],
      ['chat-opencode-switch', 'opencode', 'sw-oc-1']
    ] as const) {
      await store.updateRecord(id, {
        kind: 'commit-provider-switch',
        commit: {
          provider: 'codex',
          accountHome: CODEX_HOME,
          handoff: buildProviderSwitchHandoff({
            record: store.getRecord(id)!,
            previousHandoff: undefined,
            fromProvider: from,
            targetProvider: 'codex',
            switchBoundaryOperationId: opId,
            now: NOW
          }),
          switchBoundaryOperationId: opId,
          now: NOW
        }
      })
    }
    await closeTestAgentSessionDatabase(dir)
    await withTestAgentSessionDatabase(dir, (db) =>
      db
        .prepare(
          'INSERT INTO agent_session_owned_conversations (provider, native_id, session_id, account_home_json) VALUES (?, ?, ?, ?)'
        )
        .run('opencode', 'opencode-bad-home', 'chat-opencode-switch', JSON.stringify(CODEX_HOME))
    )
    const reopenedStore = await openTestAgentSessionRecordStore(dir)

    const copySpy = vi.fn(async () => ({ sessionId: 'opencode-copy-new' }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only store/adapter/delete hooks.
    const host = {
      deps: { store: reopenedStore, adapter: { copyConversation: copySpy } },
      serialize: async (_id: string, work: () => Promise<unknown>) => work(),
      hasSession: () => false,
      isSessionTabVisible: () => false,
      mutations: { removeStatus: vi.fn() }
    } as never
    setStructuredAgentSessionHost(host)

    const claudePath = `/home/dev/.claude-orig/projects/repo/${switchedClaudeId}.jsonl`
    const claudeRow = historySession({
      id: `local:claude:${switchedClaudeId}`,
      agent: 'claude',
      sessionId: switchedClaudeId,
      filePath: claudePath,
      resumeCommand: `claude --resume ${switchedClaudeId}`
    })
    expect(
      projectStructuredAiVaultSessions(
        { ...listResult(), sessions: [claudeRow] },
        OPENS_EVERY_STRUCTURED_CHAT
      ).sessions
    ).toEqual([
      expect.objectContaining({
        sessionId: switchedClaudeId,
        title: 'Release checklist',
        structuredSession: { sessionId: 'chat-switched', workspaceId: 'workspace-1' },
        accountHome: CLAUDE_HOME
      })
    ])
    const claudeOnly = projectStructuredAiVaultSessions(
      { ...listResult(), sessions: [claudeRow] },
      (a) => a === 'claude'
    )
    expect(claudeOnly.sessions).toEqual([])
    expect(claudeOnly.hiddenRowCount).toBe(1)

    expect(historyRowsOfChatsNamed('Release checklist')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ agent: 'claude', sessionId: switchedClaudeId })
      ])
    )
    const searchResp: AiVaultSearchResponse = {
      kind: 'results',
      hits: [
        {
          executionHostId: 'local',
          agent: 'claude',
          sessionId: switchedClaudeId,
          title: 'Old transcript',
          cwd: '/repo',
          branch: null,
          updatedAt: '2026-08-11T00:00:00.000Z',
          messageCount: 2,
          score: 1,
          resumeCommand: `claude --resume ${switchedClaudeId}`,
          source: { presence: 'present', filePath: claudePath },
          evidence: { snippet: 'matched old text', role: 'user', timestamp: null }
        }
      ],
      page: { cursor: null, hasMore: false },
      generation: 1,
      truncated: { candidates: false, snippets: 0, query: false, freshness: false },
      durationMs: 1
    }
    const projectedSearch = projectStructuredAiVaultSearchResponse(
      searchResp,
      OPENS_EVERY_STRUCTURED_CHAT
    )
    expect(projectedSearch.kind === 'results' && projectedSearch.hits).toEqual([
      expect.objectContaining({
        sessionId: switchedClaudeId,
        structuredSession: { sessionId: 'chat-switched', workspaceId: 'workspace-1' },
        evidence: { snippet: 'matched old text', role: 'user', timestamp: null }
      })
    ])

    await expect(
      assertLegacyAiVaultResumeCommandAllowed(`claude --resume ${switchedClaudeId}`, async () => {})
    ).rejects.toThrow('agent_session_ownership_unknown')
    expect(() =>
      assertLegacyAiVaultResumeAllowed({
        executionHostId: 'local',
        codexHome: null,
        agent: 'claude',
        sessionId: switchedClaudeId,
        filePath: claudePath,
        fork: false
      })
    ).toThrow('agent_session_ownership_unknown')
    expect(
      findResumeOwnership({ agent: 'claude', sessionId: switchedClaudeId, filePath: '' })
    ).toMatchObject({
      sessionId: 'chat-switched',
      provider: 'claude',
      ownerProvider: 'codex',
      role: 'earlier',
      displaced: true
    })
    expect(() =>
      requireUnownedStructuredAgentSessionAdoption({
        host,
        agent: 'claude',
        providerSessionId: switchedClaudeId,
        selfSessionId: 'chat-new-adopter'
      })
    ).not.toThrow()

    expect(
      await copyStructuredChatConversation({
        executionHostId: 'local',
        codexHome: null,
        agent: 'opencode',
        sessionId: switchedOpencodeId,
        filePath: `/home/dev/.local/share/opencode/${switchedOpencodeId}.json`,
        fork: true
      })
    ).toEqual({
      useRealCodexHome: false,
      forkedSession: { sessionId: 'opencode-copy-new', agent: 'opencode' }
    })
    expect(copySpy).toHaveBeenCalledWith({
      identity: {
        sessionId: 'chat-opencode-switch',
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'opencode',
        providerHandle: null
      },
      providerSessionId: switchedOpencodeId,
      accountHome: OPENCODE_HOME
    })
    await expect(
      copyStructuredChatConversation({
        executionHostId: 'local',
        codexHome: null,
        agent: 'opencode',
        sessionId: 'opencode-bad-home',
        filePath: '',
        fork: true
      })
    ).rejects.toThrow('This chat cannot be copied to a new CLI.')

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteOrcaChat reads only these runtime members.
    const runtime = {
      ensureStructuredAgentSessionHost: async () => {},
      reconcileStructuredQuestionAttention: () => {},
      bots: { list: () => [] },
      chatTabPeople: () => [],
      closeChatTabs: async () => ({ hostList: true }),
      getExistingOrchestrationDb: () => null
    } as unknown as OrcaRuntimeService
    expect(await deleteOrcaChat(runtime, 'chat-switched')).toEqual({ outcome: 'deleted' })
    expect(reopenedStore.listOwnedConversationsForSession('chat-switched')).toEqual([])
    expect(
      reopenedStore.deletedChats.hasConversation({
        provider: 'claude',
        providerSessionId: switchedClaudeId
      })
    ).toBe(true)
    expect(
      projectStructuredAiVaultSessions(
        { ...listResult(), sessions: [claudeRow] },
        OPENS_EVERY_STRUCTURED_CHAT
      ).sessions
    ).toEqual([])
  })
})
