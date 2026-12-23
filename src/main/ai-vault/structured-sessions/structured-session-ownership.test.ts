import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  agentSessionScopeKey,
  isPersistedAgentSessionRecord,
  type AgentSessionRecord
} from '../../../shared/agent-session/lifecycle/agent-session-record'
import { encodePersistedAgentSessionProviderHandleChain } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  claudeProviderHandle,
  codexProviderHandle
} from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  decodePersistedAgentSessionRecord,
  encodeAgentSessionRecord
} from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import {
  clearAgentSessionProviderHandoff,
  commitAgentSessionProviderSwitch
} from '../../runtime/agent-session/records/agent-session-record-provider-switch'
import type { Repo } from '../../../shared/repository/repo-types'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { createScopedWorktreeReads } from '../../runtime/workspaces/catalog/scoped-worktree-row-resolution'
import { createStoreWorkspaceDirectoryReader } from '../../runtime/workspaces/catalog/store-workspace-directory-resolution'
import {
  assertLegacyAiVaultResumeCommandAllowed,
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSessions
} from './structured-session-ownership'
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

it('folds transcripts from before in-chat agent switches into one owning chat', () => {
  const oldClaude = '019fd532-7c11-7a90-b6de-4e1a2c3d5f61'
  const codexThread = '019fd532-7c11-7a90-b6de-4e1a2c3d5f62'
  const newClaude = '019fd532-7c11-7a90-b6de-4e1a2c3d5f63'
  const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/fixture/claude' } as const
  const codexHome = { variable: 'CODEX_HOME', path: '/fixture/codex' } as const
  const lease = agentSessionLeaseFixture({
    sessionId: 'session-alpha',
    claimStatus: 'released',
    ownerProcess: null,
    provenHandleLinkId: null
  })
  const fixture = agentSessionRecordFixture(lease)
  const link = (
    linkId: string,
    fence: number,
    handle: ReturnType<typeof claudeProviderHandle>
  ) => ({
    linkId,
    origin: 'created' as const,
    mintedAtFence: fence,
    observedAt: fence,
    handle
  })
  let record: AgentSessionRecord = {
    ...fixture,
    provider: 'claude',
    accountHome: claudeHome,
    providerHandleChain: [
      link('claude-1', lease.runtimeFence, claudeProviderHandle(oldClaude, null)),
      {
        ...link('claude-resume', lease.runtimeFence, claudeProviderHandle(oldClaude, 'leaf-1')),
        origin: 'resumed'
      }
    ]
  }
  record = commitAgentSessionProviderSwitch(record, {
    provider: 'codex',
    accountHome: codexHome,
    handoff: {
      fromProvider: 'claude',
      toProvider: 'codex',
      switchedAt: 3_000,
      contextRequired: true,
      previousHandleChain: encodePersistedAgentSessionProviderHandleChain(
        record.providerHandleChain
      ),
      previousAccountHome: record.accountHome
    },
    now: 3_000
  })
  record = {
    ...record,
    providerHandleChain: [
      link('codex-1', record.lease.runtimeFence, codexProviderHandle(codexThread))
    ]
  }
  record = clearAgentSessionProviderHandoff(record, 3_100)
  record = commitAgentSessionProviderSwitch(record, {
    provider: 'claude',
    accountHome: claudeHome,
    handoff: {
      fromProvider: 'codex',
      toProvider: 'claude',
      switchedAt: 4_000,
      contextRequired: true,
      previousHandleChain: encodePersistedAgentSessionProviderHandleChain(
        record.providerHandleChain
      ),
      previousAccountHome: record.accountHome
    },
    now: 4_000
  })
  record = clearAgentSessionProviderHandoff(record, 4_100)
  record = {
    ...record,
    providerHandleChain: [
      link('claude-2', record.lease.runtimeFence, claudeProviderHandle(newClaude, null))
    ]
  }
  expect(record.earlierProviderHandleChains).toHaveLength(2)
  expect(record.earlierProviderHandleChains?.map((entry) => entry.handleChain.length)).toEqual([
    1, 1
  ])

  const stored = encodeAgentSessionRecord(record)
  expect(isPersistedAgentSessionRecord(stored)).toBe(true)
  if (isPersistedAgentSessionRecord(stored)) {
    expect(decodePersistedAgentSessionRecord(stored).record.earlierProviderHandleChains).toEqual(
      record.earlierProviderHandleChains
    )
  }

  record = {
    ...record,
    acquiredAccount: {
      version: 1,
      hostId: 'local',
      sessionId: record.sessionId,
      scope: agentSessionScopeKey(record.location),
      context: null,
      fence: record.lease.runtimeFence,
      observedThroughFence: record.lease.runtimeFence,
      generation: 'fixture',
      spawnToken: 'fixture',
      recipe: { route: 'system', home: '/fixture/claude-acquired', configDir: null }
    }
  }
  installChats([record])
  const row = (agent: 'claude' | 'codex', sessionId: string) =>
    historySession({
      id: `local:${agent}:${sessionId}`,
      agent,
      sessionId,
      filePath:
        agent === 'codex'
          ? `/sessions/rollout-${sessionId}.jsonl`
          : `/fixture/claude/projects/repo/${sessionId}.jsonl`
    })
  const result = projectStructuredAiVaultSessions(
    {
      ...listResult(),
      sessions: [row('claude', oldClaude), row('codex', codexThread), row('claude', newClaude)]
    },
    OPENS_EVERY_STRUCTURED_CHAT
  )

  expect(result.sessions).toHaveLength(1)
  expect(result.sessions[0]).toEqual(
    expect.objectContaining({
      sessionId: newClaude,
      structuredSession: { sessionId: 'session-alpha', workspaceId: 'workspace-1' }
    })
  )
  expect(result.hiddenRowCount).toBe(2)
  const historicCodex = projectStructuredAiVaultSessions(
    { ...listResult(), sessions: [row('codex', codexThread)] },
    OPENS_EVERY_STRUCTURED_CHAT
  )
  expect(historicCodex.sessions[0]?.accountHome).toEqual(codexHome)
  expect(result.sessions[0]?.accountHome).toEqual({
    variable: 'CLAUDE_CONFIG_DIR',
    path: '/fixture/claude-acquired'
  })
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
  const variantMeta = {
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
  const hostlessTaskMeta = { [nfcId]: { ...baseMeta, taskFolderRoot: '/tasks/shared-root' } }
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
