import { afterEach, expect, it } from 'vitest'
import { createAiVaultScopeCwdMatcher } from '../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { sessionRowFilter } from '../../ai-vault-search/query/session-search-row-filter'
import { cwdKey } from '../../ai-vault-search/storage/session-search-file-records'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  admitsScopedSession,
  effectiveDiscoveryScopePaths,
  resolveScopePlacement
} from '../scope/session-scope-placed'
import {
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSessions,
  searchWithStructuredOwners
} from './structured-session-ownership'
import {
  codexChatHolding,
  historySession,
  installChats,
  listResult
} from './structured-session-ownership.test-support'
import {
  filterProjectedAiVaultSessionsByWorkspaceOwner,
  listWorkspaceOwnedSessionKeys,
  listWorkspacePlacedSessions
} from './workspace-scope-ownership'

// The host is process-wide: a shared test runner must not hand this partial one to the next file.
afterEach(() => setStructuredAgentSessionHost(null))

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

it('keeps placed group-room member sessions across backend ownership filtering and scanner pre-filter while preserving recorded workspaceId', async () => {
  const groupPath = '/path/to/group'
  const botPath = '/path/to/bot'
  const groupHomeId = 'folder:group-home'
  const botHomeId = 'folder:bot-home'
  const siblingId = 'folder:sibling'
  const memberChatId = 'bot-group-member-11111111-2222-4333-8444-555555555555'
  const memberThread = '019fd532-7c11-7a90-b6de-4e1a2c3d5f81'
  const botOwnThread = '019fd532-7c11-7a90-b6de-4e1a2c3d5f82'
  const siblingThread = '019fd532-7c11-7a90-b6de-4e1a2c3d5f83'
  const externalThread = '019fd532-7c11-7a90-b6de-4e1a2c3d5f84'

  const baseMember = codexChatHolding(memberChatId, [memberThread])
  const pastClaudeSession = 'past-claude-session-1111'
  const memberChat = {
    ...baseMember,
    location: { ...baseMember.location, workspaceId: botHomeId },
    launchDirectory: botPath,
    conversationName: 'Group alpha review',
    pastConversations: [
      {
        provider: 'claude' as const,
        nativeId: pastClaudeSession,
        clearedAt: 1
      }
    ]
  }
  const baseBotOwn = codexChatHolding('chat-bot-own', [botOwnThread])
  const botOwnChat = {
    ...baseBotOwn,
    location: { ...baseBotOwn.location, workspaceId: botHomeId },
    launchDirectory: botPath,
    conversationName: 'Bot alpha personal'
  }
  const baseSibling = codexChatHolding('chat-sibling', [siblingThread])
  const siblingChat = {
    ...baseSibling,
    location: { ...baseSibling.location, workspaceId: siblingId },
    launchDirectory: groupPath,
    conversationName: 'Sibling alpha work'
  }
  const store = installChats([memberChat, botOwnChat, siblingChat])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ownership reads only `deps.store` and `deps.groupRoomOwnerWorkspaceId`.
  setStructuredAgentSessionHost({
    deps: {
      store,
      groupRoomOwnerWorkspaceId: (sessionId: string) =>
        sessionId === memberChatId ? groupHomeId : null
    }
  } as never)

  const ownerGroup = { worktreeId: groupHomeId, sharesPath: true as const }
  const ownerBot = { worktreeId: botHomeId }
  const ownerSibling = { worktreeId: siblingId, sharesPath: true as const }

  expect(listWorkspaceOwnedSessionKeys(ownerGroup)).toEqual([
    `codex\0${memberThread}`,
    `claude\0${pastClaudeSession}`,
    `codex\0${memberChatId}`
  ])
  expect(listWorkspaceOwnedSessionKeys(ownerBot)).toEqual([
    `codex\0${botOwnThread}`,
    'codex\0chat-bot-own'
  ])

  const placedGroup = listWorkspacePlacedSessions(ownerGroup, { [botHomeId]: botPath })
  expect(placedGroup).toEqual({
    sessionKeys: [
      `codex\0${memberThread}`,
      `claude\0${pastClaudeSession}`,
      `codex\0${memberChatId}`
    ],
    scopePaths: [botPath]
  })
  expect(listWorkspacePlacedSessions(ownerBot)).toEqual({ sessionKeys: [], scopePaths: [] })
  expect(listWorkspacePlacedSessions(ownerSibling)).toEqual({ sessionKeys: [], scopePaths: [] })

  const scanOptions = {
    scopePaths: [groupPath],
    scopeOnly: true,
    scopeWorkspaceId: groupHomeId,
    scopeWorkspaceSharesPath: true,
    scopeOwnedSessionKeys: listWorkspaceOwnedSessionKeys(ownerGroup) ?? undefined,
    scopePlacedSessionKeys: placedGroup?.sessionKeys,
    scopePlacedPaths: placedGroup?.scopePaths
  }
  const placement = resolveScopePlacement(scanOptions)
  const inGroupScope = createAiVaultScopeCwdMatcher([groupPath])
  expect(effectiveDiscoveryScopePaths(scanOptions)).toEqual([groupPath, botPath])

  const row = (sessionId: string, cwd: string) =>
    historySession({
      id: `local:codex:${sessionId}`,
      sessionId,
      cwd,
      filePath: `/sessions/rollout-${sessionId}.jsonl`
    })
  const rawRows = [
    row(memberThread, botPath),
    row(botOwnThread, botPath),
    row(siblingThread, groupPath),
    row(externalThread, groupPath)
  ]
  expect(
    rawRows
      .filter((s) => admitsScopedSession(s, inGroupScope, placement, true))
      .map((s) => s.sessionId)
  ).toEqual([memberThread])

  const projected = projectStructuredAiVaultSessions(
    { ...listResult(), sessions: rawRows },
    OPENS_EVERY_STRUCTURED_CHAT
  )
  const groupFiltered = filterProjectedAiVaultSessionsByWorkspaceOwner(projected, ownerGroup, [
    groupPath
  ])
  expect(groupFiltered.sessions.map((s) => s.sessionId)).toEqual([memberThread])
  expect(groupFiltered.sessions[0]?.structuredSession).toEqual({
    sessionId: memberChatId,
    workspaceId: botHomeId
  })
  expect(groupFiltered.hiddenRowCount).toBe(3)

  const botFiltered = filterProjectedAiVaultSessionsByWorkspaceOwner(projected, ownerBot, [botPath])
  expect(botFiltered.sessions.map((s) => s.sessionId)).toEqual([botOwnThread])

  let seenNamed: string[] = []
  let seenPlaced: readonly string[] | undefined
  const searchResponse = await searchWithStructuredOwners(
    async (chatNamed, placedSessionKeys) => {
      seenNamed = chatNamed.map((c) => c.sessionId)
      seenPlaced = placedSessionKeys
      return {
        kind: 'results',
        hits: rawRows.map((s) => ({
          agent: 'codex' as const,
          sessionId: s.sessionId,
          title: 'Alpha',
          cwd: s.cwd,
          branch: null,
          model: null,
          score: 1,
          updatedAt: '2026-08-11T00:00:00.000Z',
          modifiedAt: '2026-08-11T00:00:00.000Z',
          messageCount: 1,
          source: { presence: 'present' as const, filePath: s.filePath },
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
      workspaceOwner: ownerGroup
    }
  )
  expect(seenNamed).toEqual([memberThread, memberChatId])
  expect(seenPlaced).toEqual([
    `codex\0${memberThread}`,
    `claude\0${pastClaudeSession}`,
    `codex\0${memberChatId}`
  ])
  expect(
    searchResponse.kind === 'results'
      ? searchResponse.hits.map((h) => ({
          sessionId: h.sessionId,
          workspaceId: h.structuredSession?.workspaceId
        }))
      : []
  ).toEqual([{ sessionId: memberThread, workspaceId: botHomeId }])

  const rowFilter = sessionRowFilter({ scopePaths: [groupPath], placedSessionKeys: seenPlaced })
  expect(rowFilter.conditions.some((sql) => sql.includes('UNION'))).toBe(true)
  expect(rowFilter.matchesScope(cwdKey(botPath), 'codex', memberThread)).toBe(true)
  expect(rowFilter.matchesScope(cwdKey(botPath), 'claude', pastClaudeSession)).toBe(true)
  expect(rowFilter.matchesScope(cwdKey(botPath), 'codex', botOwnThread)).toBe(false)

  let botPlaced: readonly string[] | undefined
  const botSearch = await searchWithStructuredOwners(
    async (_chatNamed, placedSessionKeys) => {
      botPlaced = placedSessionKeys
      return {
        kind: 'results',
        hits: rawRows.slice(0, 2).map((s) => ({
          agent: 'codex' as const,
          sessionId: s.sessionId,
          title: 'Alpha',
          cwd: s.cwd,
          branch: null,
          model: null,
          score: 1,
          updatedAt: '2026-08-11T00:00:00.000Z',
          modifiedAt: '2026-08-11T00:00:00.000Z',
          messageCount: 1,
          source: { presence: 'present' as const, filePath: s.filePath },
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
      workspaceOwner: ownerBot
    }
  )
  expect(botPlaced).toBeUndefined()
  expect(botSearch.kind === 'results' ? botSearch.hits.map((h) => h.sessionId) : []).toEqual([
    botOwnThread
  ])
})
