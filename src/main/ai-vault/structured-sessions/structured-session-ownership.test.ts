import { afterEach, expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  assertLegacyAiVaultResumeCommandAllowed,
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSessions,
  searchWithStructuredOwners
} from './structured-session-ownership'
import { filterProjectedAiVaultSessionsByWorkspaceOwner } from './workspace-scope-ownership'
import {
  codexChatHolding,
  historySession,
  installChats,
  installOwnership,
  listResult,
  PROVIDER_SESSION
} from './structured-session-ownership.test-support'

// The host is process-wide: a shared test runner must not hand this partial one to the next file.
afterEach(() => setStructuredAgentSessionHost(null))

it.each([
  // The line Session History copies for a real-home Codex session.
  `cd '/repo' && env -u CODEX_HOME -u ORCA_CODEX_HOME codex 'resume' '${PROVIDER_SESSION}'`,
  `sudo -u dev codex resume ${PROVIDER_SESSION}`
])('refuses an owned resume behind launcher options: %s', async (command) => {
  installOwnership()

  await expect(
    assertLegacyAiVaultResumeCommandAllowed(command, async () => undefined)
  ).rejects.toThrow('agent_session_conflict')
})

it('lists a Cursor ACP session only as its owning chat, previewed from the last turn', () => {
  const owned = '6f1c2a54-0d4e-4c55-9a7e-2b8f0c1d3e4a'
  installOwnership({
    handle: { transport: 'acp', agent: 'cursor', nativeId: owned },
    providerSessionId: owned,
    lastTurn: {
      state: 'settled',
      at: Date.parse('2026-11-20T09:30:00.000Z'),
      prompt: 'Fix the build',
      reply: 'Fixed.'
    }
  })
  const acpRow = (sessionId: string) =>
    historySession({
      id: `local:cursor:${sessionId}`,
      agent: 'cursor',
      sessionId,
      filePath: `/home/ada/.cursor/acp-sessions/${sessionId}/store.db`,
      messageCount: 0,
      resumeCommand: ''
    })
  const result = projectStructuredAiVaultSessions(
    {
      ...listResult(),
      sessions: [
        acpRow(owned),
        // Forgotten since the scan.
        acpRow('aaaaaaaa-0000-4000-8000-000000000000'),
        // A runtime host projected its own chat's row before this one restamped it.
        {
          ...acpRow('bbbbbbbb-0000-4000-8000-000000000000'),
          executionHostId: 'runtime:remote',
          structuredSession: { sessionId: 'remote-chat', workspaceId: 'remote-workspace' }
        }
      ]
    },
    OPENS_EVERY_STRUCTURED_CHAT
  )

  expect(result.sessions).toEqual([
    expect.objectContaining({
      sessionId: owned,
      structuredSession: { sessionId: 'session-alpha', workspaceId: 'workspace-1' },
      previewMessages: [
        { role: 'user', text: 'Fix the build', timestamp: '2026-11-20T09:30:00.000Z' },
        { role: 'assistant', text: 'Fixed.', timestamp: '2026-11-20T09:30:00.000Z' }
      ]
    }),
    expect.objectContaining({ sessionId: 'bbbbbbbb-0000-4000-8000-000000000000' })
  ])
})

it('lists a chat that holds a rewound-away conversation once, as its head', () => {
  const original = '019fd532-7c11-7a90-b6de-4e1a2c3d5f61'
  const rewound = '019fd532-7c11-7a90-b6de-4e1a2c3d5f62'
  installChats([codexChatHolding('chat-1', [original, rewound])])
  const row = (sessionId: string) =>
    historySession({
      id: `local:codex:${sessionId}`,
      sessionId,
      filePath: `/sessions/rollout-${sessionId}.jsonl`
    })

  const result = projectStructuredAiVaultSessions(
    { ...listResult(), sessions: [row(original), row(rewound)] },
    OPENS_EVERY_STRUCTURED_CHAT
  )

  expect(result.sessions).toEqual([
    expect.objectContaining({
      sessionId: rewound,
      structuredSession: { sessionId: 'chat-1', workspaceId: 'workspace-1' }
    })
  ])
  // Show more still sees a full scan.
  expect(result.hiddenRowCount).toBe(1)
})

it('filters projected Workspace-scope lists and search results by workspace ownership on shared folder paths', async () => {
  const folderPath = '/path/to/P'
  const idP = `repo-folder::${folderPath}`
  const idB = `${idP}::workspace:11111111-2222-4333-8444-555555555555`
  const threadP = '019fd532-7c11-7a90-b6de-4e1a2c3d5f71'
  const threadB = '019fd532-7c11-7a90-b6de-4e1a2c3d5f72'
  const external = '019fd532-7c11-7a90-b6de-4e1a2c3d5f73'
  const chatP = {
    ...codexChatHolding('chat-p', [threadP]),
    location: { ...codexChatHolding('chat-p', [threadP]).location, workspaceId: idP },
    conversationName: 'Workspace alpha feature'
  }
  const chatB = {
    ...codexChatHolding('chat-b', [threadB]),
    location: { ...codexChatHolding('chat-b', [threadB]).location, workspaceId: idB },
    conversationName: 'Workspace alpha bug'
  }
  installChats([chatP, chatB])

  const row = (sessionId: string) =>
    historySession({
      id: `local:codex:${sessionId}`,
      sessionId,
      cwd: folderPath,
      filePath: `/sessions/rollout-${sessionId}.jsonl`
    })

  const projected = projectStructuredAiVaultSessions(
    { ...listResult(), sessions: [row(threadP), row(threadB), row(external)] },
    OPENS_EVERY_STRUCTURED_CHAT
  )
  const ownerB = { worktreeId: idB, sharesPath: true as const }
  const filtered = filterProjectedAiVaultSessionsByWorkspaceOwner(projected, ownerB, [folderPath])
  expect(filtered.sessions.map((s) => s.sessionId)).toEqual([threadB])
  expect(filtered.hiddenRowCount).toBe(2)

  let seenNamed: string[] = []
  const searchResponse = await searchWithStructuredOwners(
    async (chatNamed) => {
      seenNamed = chatNamed.map((c) => c.sessionId)
      return {
        kind: 'results',
        hits: [threadP, threadB, external].map((sessionId) => ({
          agent: 'codex' as const,
          sessionId,
          title: 'Workspace alpha',
          cwd: folderPath,
          branch: null,
          model: null,
          score: 1,
          updatedAt: '2026-08-11T00:00:00.000Z',
          modifiedAt: '2026-08-11T00:00:00.000Z',
          messageCount: 1,
          source: { presence: 'present' as const, filePath: `/sessions/${sessionId}.jsonl` },
          evidence: { snippet: 'alpha', role: 'user' as const, timestamp: null }
        })),
        page: { cursor: null, hasMore: false },
        generation: 1,
        truncated: { candidates: false, snippets: 0, query: false, freshness: false },
        durationMs: 1
      }
    },
    {
      query: 'alpha',
      opensChat: OPENS_EVERY_STRUCTURED_CHAT,
      workspaceOwner: ownerB
    }
  )

  expect(seenNamed).toEqual([threadB, 'chat-b'])
  expect(
    searchResponse.kind === 'results' ? searchResponse.hits.map((h) => h.sessionId) : []
  ).toEqual([threadB])
})
