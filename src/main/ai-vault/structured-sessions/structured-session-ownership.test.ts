import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { agentSessionLeaseFixture } from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { Repo } from '../../../shared/repository/repo-types'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { createScopedWorktreeReads } from '../../runtime/workspaces/catalog/scoped-worktree-row-resolution'
import { createStoreWorkspaceDirectoryReader } from '../../runtime/workspaces/catalog/store-workspace-directory-resolution'
import { parseResumeInvocations } from './resume-invocations'
import {
  assertLegacyAiVaultResumeCommandAllowed,
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSessions,
  searchWithStructuredOwners
} from './structured-session-ownership'
import {
  filterProjectedAiVaultSessionsByWorkspaceOwner,
  listWorkspaceOwnedSessionKeys,
  listWorkspacePlacedSessions
} from './workspace-scope-ownership'
import {
  admitsScopedSession,
  effectiveDiscoveryScopePaths,
  resolveScopePlacement
} from '../scope/session-scope-placed'
import { createAiVaultScopeCwdMatcher } from '../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { sessionRowFilter } from '../../ai-vault-search/query/session-search-row-filter'
import { cwdKey } from '../../ai-vault-search/storage/session-search-file-records'
import {
  codexChatHolding,
  historySession,
  installChats,
  installOwnership,
  listResult,
  PROVIDER_SESSION
} from './structured-session-ownership.test-support'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'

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

it('reads a line of any length: refuses an owned resume at its end, allows long prose', async () => {
  installOwnership()
  const ensure = async () => undefined
  const resumeAtEnd = `${'echo a; '.repeat(20_000)}codex resume ${PROVIDER_SESSION}`
  // The bounded read cannot reach the resume, so it must not report the line as clear.
  expect(parseResumeInvocations(resumeAtEnd)).not.toEqual([])
  await expect(assertLegacyAiVaultResumeCommandAllowed(resumeAtEnd, ensure)).rejects.toThrow(
    'agent_session_conflict'
  )
  const prose = 'please look at the log (below) and fix it. '.repeat(5_000)
  await assertLegacyAiVaultResumeCommandAllowed(prose, ensure)
  await assertLegacyAiVaultResumeCommandAllowed(`codex "${prose}"`, ensure)
})

it('allows a resume quoted in prose but refuses one in a subshell', async () => {
  const scope = { wslDistro: null }
  const ensure = async () => undefined
  installOwnership({ provider: 'claude' })
  for (const prose of [
    'Pick up the earlier work (claude --continue) and finish the tests',
    'Document the short form (claude -c).',
    'Explain what $(claude --continue) prints',
    `The old session is there (claude --resume ${PROVIDER_SESSION}) if needed`,
    'Run it there (cd /repo && claude --continue) first',
    'Explain $(cd /repo && claude --continue) now',
    '(Reminder) claude --continue restores the chat'
  ]) {
    await expect(
      assertLegacyAiVaultResumeCommandAllowed(prose, ensure, scope),
      prose
    ).resolves.toBeUndefined()
  }
  for (const command of [
    '(claude --continue)',
    `echo $(claude --resume ${PROVIDER_SESSION})`,
    'x=$(cd /repo && claude -c -p "fix")'
  ]) {
    await expect(
      assertLegacyAiVaultResumeCommandAllowed(command, ensure, scope),
      command
    ).rejects.toThrow('agent_session_conflict')
  }
  installOwnership()
  await assertLegacyAiVaultResumeCommandAllowed(
    'Say how to reopen it (codex resume) in the README',
    ensure,
    scope
  )
})

it('blocks an Agent Teams lead from writing a chat-owned Claude session but allows a fork', async () => {
  installOwnership({ provider: 'claude' })
  const command = `env FOO=1 orca-ide claude-teams --resume ${PROVIDER_SESSION}`
  const ensure = async () => undefined
  await expect(assertLegacyAiVaultResumeCommandAllowed(command, ensure)).rejects.toThrow(
    'agent_session_conflict'
  )
  await assertLegacyAiVaultResumeCommandAllowed(`${command} --fork-session`, ensure)
  await assertLegacyAiVaultResumeCommandAllowed(
    'orca-ide claude-teams --append-system-prompt --continue',
    ensure
  )
  await expect(
    assertLegacyAiVaultResumeCommandAllowed(
      `${command} --append-system-prompt --fork-session`,
      ensure
    )
  ).rejects.toThrow('agent_session_conflict')
})

it('allows targetless claude --continue in unrelated workspaces while blocking matching dirs and bucket collisions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-claude-continue-scope-'))
  try {
    const dirA = join(root, 'ws_a')
    const dirACollide = join(root, 'ws-a')
    const dirB = join(root, 'ws-b')
    const subA = join(dirA, 'sub')
    mkdirSync(dirA)
    mkdirSync(subA)
    mkdirSync(dirACollide)
    mkdirSync(dirB)

    installOwnership({
      provider: 'claude',
      workspaceId: 'folder:ws-a',
      resolveWorkspacePath: async (id) => {
        if (id === 'folder:ws-a') {
          return dirA
        }
        throw new Error('not_found')
      }
    })
    const ensure = async () => undefined
    const scopeB = { cwd: dirB, wslDistro: null }

    await assertLegacyAiVaultResumeCommandAllowed('claude --continue', ensure, scopeB)
    await assertLegacyAiVaultResumeCommandAllowed('claude -c "fix tests"', ensure, scopeB)
    await assertLegacyAiVaultResumeCommandAllowed(
      'env FOO=1 orca-ide claude-teams --continue',
      ensure,
      scopeB
    )
    // Existing subdirectory does not fall back to workspace root.
    await assertLegacyAiVaultResumeCommandAllowed('claude --continue', ensure, {
      cwd: subA,
      missingCwdFallback: dirA,
      wslDistro: null
    })

    await expect(
      assertLegacyAiVaultResumeCommandAllowed('claude --continue', ensure, {
        cwd: dirA,
        wslDistro: null
      })
    ).rejects.toThrow('agent_session_conflict')
    await expect(
      assertLegacyAiVaultResumeCommandAllowed('claude --continue', ensure, {
        cwd: dirACollide,
        wslDistro: null
      })
    ).rejects.toThrow('agent_session_conflict')
    // Nonexistent cwd collapses dot-segments and checks missing-dir fallback into owned workspace.
    await expect(
      assertLegacyAiVaultResumeCommandAllowed('claude --continue', ensure, {
        cwd: join(root, 'missing-dir', '..', 'ws_a'),
        wslDistro: null
      })
    ).rejects.toThrow('agent_session_conflict')
    await expect(
      assertLegacyAiVaultResumeCommandAllowed('claude --continue', ensure, {
        cwd: join(root, 'does-not-exist'),
        missingCwdFallback: dirA,
        wslDistro: null
      })
    ).rejects.toThrow('agent_session_conflict')
    await expect(
      assertLegacyAiVaultResumeCommandAllowed('claude --continue', ensure, {
        cwd: join(root, 'does-not-exist'),
        missingCwdFallback: null,
        wslDistro: null
      })
    ).rejects.toThrow('agent_session_conflict')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('opens the bare claude --resume picker once no chat may still be writing', async () => {
  const ensure = async () => undefined
  const scope = { cwd: tmpdir(), wslDistro: null }
  const live = agentSessionLeaseFixture()
  const releasedUnproven = {
    ...live,
    claimStatus: 'released' as const,
    ownerProcess: null,
    reservedSpawnToken: null
  }
  const exited = {
    ...releasedUnproven,
    deathEvidence: {
      kind: 'exit-observed' as const,
      detail: 'exited',
      observedAt: 1,
      ownerFence: 7
    }
  }
  const pickers = [
    'claude --resume',
    'claude -r',
    'claude --dangerously-skip-permissions -r',
    'claude --resume --append-system-prompt --continue'
  ]
  const choosesConversation = [
    `claude --resume ${PROVIDER_SESSION}`,
    `claude --resume=${PROVIDER_SESSION}`,
    "claude --resume ''",
    'claude --resume=',
    `claude --resume --resume ${PROVIDER_SESSION}`,
    `claude --resume --resume=${PROVIDER_SESSION}`,
    `claude --resume --session-id ${PROVIDER_SESSION}`,
    `claude --resume --session-id=${PROVIDER_SESSION}`,
    'claude --continue --resume',
    'claude --resume -pc',
    'claude --bg --resume',
    'claude -r --background',
    'claude --resume --worktree',
    'claude --resume -wother',
    'claude --resume --from-pr',
    'claude --resume --teleport',
    'claude --resume --tmux=classic'
  ]

  // The chat's workspace is unrelated to the terminal's: Claude's picker can list every project.
  installOwnership({ provider: 'claude', ownerObservation: live })
  for (const command of [...pickers, ...choosesConversation]) {
    await expect(
      assertLegacyAiVaultResumeCommandAllowed(command, ensure, scope),
      command
    ).rejects.toThrow('agent_session_conflict')
  }
  await assertLegacyAiVaultResumeCommandAllowed('claude --resume --fork-session', ensure, scope)

  installOwnership({ provider: 'claude', ownerObservation: releasedUnproven })
  await expect(
    assertLegacyAiVaultResumeCommandAllowed('claude --resume', ensure, scope)
  ).rejects.toThrow('agent_session_ownership_unknown')

  installOwnership({ provider: 'claude', ownerObservation: exited })
  for (const command of pickers) {
    await expect(
      assertLegacyAiVaultResumeCommandAllowed(command, ensure, scope),
      command
    ).resolves.toBeUndefined()
  }
  for (const command of choosesConversation) {
    await expect(
      assertLegacyAiVaultResumeCommandAllowed(command, ensure, scope),
      command
    ).rejects.toThrow('agent_session_ownership_unknown')
  }

  installOwnership({
    provider: 'codebuddy',
    ownerObservation: exited,
    handle: { transport: 'acp', agent: 'codebuddy', nativeId: PROVIDER_SESSION }
  })
  await expect(
    assertLegacyAiVaultResumeCommandAllowed('codebuddy --resume', ensure, scope)
  ).rejects.toThrow('agent_session_ownership_unknown')
})

it.skipIf(process.platform === 'win32')(
  'blocks targetless claude --continue through symlink aliases including POSIX backslashes',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-claude-continue-symlink-'))
    try {
      const dirA = join(root, 'ws_a')
      const linkA = join(root, 'link-a')
      const backslashLink = join(root, 'alias\\name')
      mkdirSync(dirA)
      symlinkSync(dirA, linkA)
      symlinkSync(dirA, backslashLink)

      installOwnership({
        provider: 'claude',
        workspaceId: `repo-a::${dirA}`
      })
      const ensure = async () => undefined

      await expect(
        assertLegacyAiVaultResumeCommandAllowed('claude --continue', ensure, {
          cwd: linkA,
          wslDistro: null
        })
      ).rejects.toThrow('agent_session_conflict')
      await expect(
        assertLegacyAiVaultResumeCommandAllowed('claude --continue', ensure, {
          cwd: backslashLink,
          wslDistro: null
        })
      ).rejects.toThrow('agent_session_conflict')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)

it('fails closed when cwd-changing launchers, flags, unknown scope, or non-Claude providers are used', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-claude-continue-guard-'))
  try {
    const dirA = join(root, 'ws-a')
    const dirB = join(root, 'ws-b')
    mkdirSync(dirA)
    mkdirSync(dirB)

    installOwnership({
      provider: 'claude',
      workspaceId: '__orca_floating__',
      launchDirectory: dirA
    })
    const ensure = async () => undefined
    const scopeB = { cwd: dirB, wslDistro: null }

    await expect(
      assertLegacyAiVaultResumeCommandAllowed(`cd '${dirA}' && claude --continue`, ensure, scopeB)
    ).rejects.toThrow('agent_session_conflict')
    await expect(
      assertLegacyAiVaultResumeCommandAllowed(`env -C '${dirA}' claude --continue`, ensure, scopeB)
    ).rejects.toThrow('agent_session_conflict')
    await expect(
      assertLegacyAiVaultResumeCommandAllowed(
        `env -ufoo_u -C${dirA} claude --continue`,
        ensure,
        scopeB
      )
    ).rejects.toThrow('agent_session_conflict')
    await expect(
      assertLegacyAiVaultResumeCommandAllowed(
        `npm exec --prefix=${dirA} claude --continue`,
        ensure,
        scopeB
      )
    ).rejects.toThrow('agent_session_conflict')
    await expect(
      assertLegacyAiVaultResumeCommandAllowed(
        `npm exec -p --prefix=${dirA} claude --continue`,
        ensure,
        scopeB
      )
    ).rejects.toThrow('agent_session_conflict')
    await expect(
      assertLegacyAiVaultResumeCommandAllowed(
        `pnpm exec -C${dirA} claude --continue`,
        ensure,
        scopeB
      )
    ).rejects.toThrow('agent_session_conflict')
    await expect(
      assertLegacyAiVaultResumeCommandAllowed(
        'pnpm exec --filter=pkg claude --continue',
        ensure,
        scopeB
      )
    ).rejects.toThrow('agent_session_conflict')
    await expect(
      assertLegacyAiVaultResumeCommandAllowed('claude --continue -wother', ensure, scopeB)
    ).rejects.toThrow('agent_session_conflict')
    await expect(
      assertLegacyAiVaultResumeCommandAllowed('claude --continue --tmux=classic', ensure, scopeB)
    ).rejects.toThrow('agent_session_conflict')
    await expect(
      assertLegacyAiVaultResumeCommandAllowed(
        `claude --continue --resume ${PROVIDER_SESSION}`,
        ensure,
        scopeB
      )
    ).rejects.toThrow('agent_session_conflict')
    await expect(
      assertLegacyAiVaultResumeCommandAllowed('claude --resume', ensure, scopeB)
    ).rejects.toThrow('agent_session_conflict')
    await expect(
      assertLegacyAiVaultResumeCommandAllowed('claude --continue', ensure)
    ).rejects.toThrow('agent_session_conflict')

    // CodeBuddy keeps global targetless refusal because its bucket layout differs from Claude's.
    installOwnership({
      provider: 'codebuddy',
      workspaceId: `repo-a::${dirA}`,
      handle: { transport: 'acp', agent: 'codebuddy', nativeId: PROVIDER_SESSION }
    })
    await expect(
      assertLegacyAiVaultResumeCommandAllowed('codebuddy --continue', ensure, scopeB)
    ).rejects.toThrow('agent_session_conflict')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('preserves variant TaskFolder roots and fails closed on ambiguous multi-host metadata without Git scans', () => {
  const localRepo: Repo = {
    id: 'repo-1',
    path: '/work/café',
    displayName: 'repo-1',
    badgeColor: '#000',
    addedAt: 1,
    kind: 'git'
  }
  const sshTwin: Repo = { ...localRepo, connectionId: 'ssh-box' }
  const nfcId = 'repo-1::/work/caf\u00e9'
  const nfdId = 'repo-1::/work/cafe\u0301'
  const baseMeta = {
    displayName: '',
    comment: '',
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    isArchived: false,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    lastActivityAt: 1
  }

  // Empty canonical row must not shadow a variant-spelling taskFolderRoot.
  const variantMeta: Record<string, WorktreeMeta> = {
    [nfcId]: baseMeta,
    [nfdId]: { ...baseMeta, taskFolderRoot: '/tasks/cafe-root' }
  }
  const singleStore = partialRuntimeStore({
    getRepos: () => [localRepo],
    getAllWorktreeMeta: () => variantMeta,
    getWorktreeMeta: (id) => variantMeta[id],
    peekWorktreeMetaForHost: (id) => variantMeta[id]
  })
  const singleReader = createStoreWorkspaceDirectoryReader(
    () => singleStore,
    singleStore,
    createScopedWorktreeReads()
  )
  expect(
    singleReader.resolveParsedWorktree(nfcId, { repoId: 'repo-1', worktreePath: '/work/caf\u00e9' })
  ).toBe('/tasks/cafe-root')

  // Legacy hostless taskFolderRoot across multi-host repo twins must fail closed (throw), not drop taskFolderRoot.
  const hostlessTaskMeta: Record<string, WorktreeMeta> = {
    [nfcId]: { ...baseMeta, taskFolderRoot: '/tasks/shared-root' }
  }
  const twinStore = partialRuntimeStore({
    getRepos: () => [localRepo, sshTwin],
    getAllWorktreeMeta: () => hostlessTaskMeta,
    getWorktreeMeta: (id) => hostlessTaskMeta[id],
    peekWorktreeMetaForHost: (id) => hostlessTaskMeta[id]
  })
  const twinReader = createStoreWorkspaceDirectoryReader(
    () => twinStore,
    twinStore,
    createScopedWorktreeReads()
  )
  expect(() =>
    twinReader.resolveParsedWorktree(nfcId, { repoId: 'repo-1', worktreePath: '/work/caf\u00e9' })
  ).toThrow('worktree_execution_host_unresolved')

  // Moved folder repo does not remap a stale workspaceId away from its parsed path.
  const movedFolderRepo: Repo = {
    ...localRepo,
    kind: 'folder',
    path: '/work/new-folder',
    executionHostId: LOCAL_EXECUTION_HOST_ID
  }
  const folderStore = partialRuntimeStore({
    getRepos: () => [movedFolderRepo],
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined
  })
  const folderReader = createStoreWorkspaceDirectoryReader(
    () => folderStore,
    folderStore,
    createScopedWorktreeReads()
  )
  expect(
    folderReader.resolveParsedWorktree('repo-1::/work/old-folder', {
      repoId: 'repo-1',
      worktreePath: '/work/old-folder'
    })
  ).toBe('/work/old-folder')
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
