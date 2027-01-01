import { prepareStructuredChatCliFork } from './structured-chat-cli-fork'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { mkdirSync, mkdtempSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { Repo } from '../../../shared/repository/repo-types'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { createScopedWorktreeReads } from '../../runtime/workspaces/catalog/scoped-worktree-row-resolution'
import { createStoreWorkspaceDirectoryReader } from '../../runtime/workspaces/catalog/store-workspace-directory-resolution'
import { parseResumeInvocations } from './resume-invocations'
import { assertLegacyAiVaultResumeCommandAllowed } from './structured-session-ownership'
import { installOwnership, PROVIDER_SESSION } from './structured-session-ownership.test-support'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { resolveTerminalStartupCwd } from '#shared/shell/launch/terminal-startup-cwd'
import { resolveStartupCwdWithFallback } from '../../pty/host-env/spawn-startup-target'
import { RuntimeAgentLaunchPreparation } from '../../runtime/terminal/launch/runtime-agent-launch-preparation'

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

it('opens a Claude terminal fork only after the chat has run in the new copy folder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-chat-fork-'))
  try {
    const home = join(root, 'copy')
    const fixture = agentSessionRecordFixture()
    const record = {
      ...fixture,
      agentCopy: 'claude.gateway',
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: root },
      providerHandleChain: [
        {
          ...fixture.providerHandleChain[0]!,
          handle: claudeProviderHandle(PROVIDER_SESSION, 'leaf')
        }
      ],
      launchedAccount: {
        fence: 2,
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: home },
        copyHome: true as const
      }
    }
    const bucket = join(home, 'projects', 'workspace')
    mkdirSync(bucket, { recursive: true })
    const filePath = join(bucket, `${PROVIDER_SESSION}.jsonl`)
    writeFileSync(filePath, '{"uuid":"leaf"}\n')
    let selected = home
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fork reads only the source record, workspace, copy folder and saved content.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          selectWritableRecord: () => ({ kind: 'present' }),
          requireWritableRecord: () => record
        },
        resolveWorkspacePath: async () => root,
        resolveClaudeCopyHome: () => selected
      },
      savedContent: async () => 'content'
    } as never)
    const fork = () =>
      prepareStructuredChatCliFork(
        {
          sourceChat: { sessionId: record.sessionId, workspaceId: record.location.workspaceId },
          fork: true
        },
        async () => ({ useRealCodexHome: false })
      )
    expect((await fork()).cliForkSource).toMatchObject({ agentCopy: 'claude.gateway', filePath })
    selected = join(root, 'new-copy')
    await expect(fork()).rejects.toThrow('Send a message')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')(
  'checks the real startup cwd fallback before admitting a directory-scoped resume',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-resume-cwd-fallback-'))
    try {
      const plain = join(root, 'docs')
      const literal = join(root, 'docs ')
      mkdirSync(plain)
      installOwnership({ provider: 'claude', launchDirectory: root })
      const workspace = {
        id: 'fixture',
        path: root,
        connectionId: null,
        repo: null,
        folderWorkspace: null
      }
      const launch = new RuntimeAgentLaunchPreparation({
        getStore: () => null,
        getRuntimeId: () => 'fixture-runtime',
        getAccounts: () => {
          throw new Error('account lookup is not part of admission')
        },
        ensureStructuredAgentSessionHost: async () => undefined
      })
      const command = { command: 'claude --continue', checkResume: 'command' as const }
      const startup = () =>
        resolveStartupCwdWithFallback(
          {
            worktreeId: workspace.id,
            cwd: literal,
            resolveStartupCwd: (_id, cwd, fallback) =>
              resolveTerminalStartupCwd(root, cwd, fallback)
          },
          { shellOverride: undefined, terminalWindowsWslDistro: null }
        )

      // No process launches: compare the real target calculation with the real pre-start admission.
      expect((await startup()).cwd).toBe(root)
      await expect(
        launch.checkFreshStart(workspace, literal, undefined, command, command)
      ).rejects.toThrow('agent_session_conflict')

      // If the exact requested directory exists, it is not a fallback to the owned root.
      mkdirSync(literal)
      expect((await startup()).cwd).toBe(literal)
      await expect(
        launch.checkFreshStart(workspace, literal, undefined, command, command)
      ).resolves.toBeUndefined()
      await expect(
        launch.checkFreshStart(workspace, plain, undefined, command, command)
      ).resolves.toBeUndefined()

      // A sibling with different literal whitespace and a different provider bucket is unrelated.
      installOwnership({ provider: 'claude', launchDirectory: plain })
      await expect(
        launch.checkFreshStart(workspace, literal, undefined, command, command)
      ).resolves.toBeUndefined()
      await expect(
        launch.checkFreshStart(workspace, plain, undefined, command, command)
      ).rejects.toThrow('agent_session_conflict')
      installOwnership({ provider: 'claude', launchDirectory: literal })
      await expect(
        launch.checkFreshStart(workspace, plain, undefined, command, command)
      ).resolves.toBeUndefined()
      await expect(
        launch.checkFreshStart(workspace, literal, undefined, command, command)
      ).rejects.toThrow('agent_session_conflict')
      const bucketCollision = join(root, 'docs-')
      mkdirSync(bucketCollision)
      await expect(
        launch.checkFreshStart(workspace, bucketCollision, undefined, command, command)
      ).rejects.toThrow('agent_session_conflict')

      installOwnership({ provider: 'claude', launchDirectory: root })
      // Literal aliases also retain the normal ownership fence.
      rmdirSync(literal)
      symlinkSync(root, literal)
      await expect(
        launch.checkFreshStart(workspace, literal, undefined, command, command)
      ).rejects.toThrow('agent_session_conflict')
      installOwnership({ provider: 'claude', launchDirectory: literal })
      await expect(
        launch.checkFreshStart(workspace, root, undefined, command, command)
      ).rejects.toThrow('agent_session_conflict')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)
