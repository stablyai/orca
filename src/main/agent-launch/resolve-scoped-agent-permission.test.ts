import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { folderWorkspaceToWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '#shared/remote-runtime/cli-agent-caller-capability'
import type { AgentPermissionSettings } from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import { Store } from '../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  readPersistedState
} from '../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import type { RpcDispatchStreamingOptions } from '../runtime/rpc/dispatch/dispatcher-stream-options'
import { CLIENT_UI_METHODS } from '../runtime/rpc/methods/client-state/client-ui'
import { TerminalIdentityReadContext } from '../runtime/terminal/query/terminal-identity-read-context'
import { resolveAgentTerminalCreateOptions } from '../runtime/terminal/launch/runtime-agent-terminal-startup'
import {
  resolveDeferredManagedWorktreeStartup,
  shouldDeferManagedWorktreeStartupForFolderRules
} from '../runtime/workspaces/startup/managed-worktree-create-startup'
import { WorktreeStartupPlans } from '../runtime/workspaces/startup/worktree-startup-plans'
import { resolveStartupAgentLaunchRuntime } from '../runtime/terminal/launch/agent-launch-scope-runtime'
import { StructuredAgentAccountHomes } from '../runtime/session-tabs/chat/structured-session-account-home'
import { StructuredSessionCliWriterGuard } from '../runtime/session-tabs/chat/structured-session-cli-writer-guard'
import { StructuredSessionCreates } from '../runtime/session-tabs/chat/structured-session-creates'
import { StructuredSessionLocations } from '../runtime/session-tabs/chat/structured-session-locations'
import { resolveScopedAgentPermissionOnHost } from './resolve-scoped-agent-permission'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock('../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))

let sandbox: string

beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-scoped-perm-')))
})

afterEach(async () => {
  await closeTestStores()
  await rm(sandbox, { recursive: true, force: true })
})

describe('realpath-safe host permission resolution', () => {
  it('matches subfolders and blocks .. traversal from inheriting a folder full-access rule', async () => {
    const projectA = join(sandbox, 'project-a')
    const outside = join(sandbox, 'outside')
    const subInside = join(projectA, 'packages', 'api')
    await mkdir(subInside, { recursive: true })
    await mkdir(outside, { recursive: true })

    const settings: AgentPermissionSettings = {
      agentPermissionDefault: 'ask',
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        [projectA]: {
          overrides: { antigravity: 'full-access', claude: 'full-access' }
        }
      }
    }

    // Real subfolder inside project-a gets full-access.
    expect(
      await resolveScopedAgentPermissionOnHost('antigravity', settings, { cwd: subInside })
    ).toMatchObject({ choice: 'full-access', source: 'folder-agent', scopeOrigin: 'folder' })

    // Path traversal via .. MUST resolve to outside and NOT inherit project-a.
    expect(
      await resolveScopedAgentPermissionOnHost('antigravity', settings, {
        cwd: join(projectA, '..', 'outside')
      })
    ).toEqual({ choice: 'ask', source: 'global-default' })
  })

  it.skipIf(process.platform === 'win32')(
    'blocks symlinks and dangling links from inheriting a folder full-access rule, and matches symlinked rules',
    async () => {
      const projectA = join(sandbox, 'project-a')
      const outside = join(sandbox, 'outside')
      const subInside = join(projectA, 'packages', 'api')
      await mkdir(subInside, { recursive: true })
      await mkdir(outside, { recursive: true })

      const symlinkToOutside = join(projectA, 'link-to-outside')
      await symlink(outside, symlinkToOutside)

      const danglingSymlink = join(projectA, 'dangling-link')
      await symlink(join(outside, 'does-not-exist'), danglingSymlink)

      const aliasToProjectA = join(sandbox, 'alias-to-project-a')
      await symlink(projectA, aliasToProjectA)

      const settings: AgentPermissionSettings = {
        agentPermissionDefault: 'ask',
        agentPermissionOverrides: {},
        agentPermissionFolders: {
          [projectA]: {
            overrides: { antigravity: 'full-access', claude: 'full-access' }
          }
        }
      }

      // Symlink inside project-a pointing outside MUST resolve to outside and get safe global default.
      expect(
        await resolveScopedAgentPermissionOnHost('antigravity', settings, { cwd: symlinkToOutside })
      ).toEqual({ choice: 'ask', source: 'global-default' })

      // Non-existent subdirectory beneath a symlink pointing outside MUST NOT inherit project-a.
      expect(
        await resolveScopedAgentPermissionOnHost('antigravity', settings, {
          cwd: join(symlinkToOutside, 'future-worktree')
        })
      ).toEqual({ choice: 'ask', source: 'global-default' })

      // Dangling symlink inside project-a MUST fail closed to safe global default.
      expect(
        await resolveScopedAgentPermissionOnHost('antigravity', settings, { cwd: danglingSymlink })
      ).toEqual({ choice: 'ask', source: 'global-default' })

      // Configured rule using a symlink alias still matches the canonical real directory.
      const aliasRuleSettings: AgentPermissionSettings = {
        agentPermissionDefault: 'ask',
        agentPermissionFolders: {
          [aliasToProjectA]: { default: 'full-access' }
        }
      }
      expect(
        await resolveScopedAgentPermissionOnHost('claude', aliasRuleSettings, { cwd: subInside })
      ).toMatchObject({ choice: 'full-access', source: 'folder-default', scopeOrigin: 'folder' })
    }
  )

  it('applies project overrides to worktrees located outside the project root', async () => {
    const repoRoot = join(sandbox, 'repos', 'project-a')
    const worktreePath = join(sandbox, 'orca-workspaces', 'project-a', 'feat-1')
    await mkdir(repoRoot, { recursive: true })
    await mkdir(worktreePath, { recursive: true })

    const settings: AgentPermissionSettings = {
      agentPermissionDefault: 'ask',
      agentPermissionProjects: {
        'repo-proj-a': {
          default: 'full-access'
        }
      }
    }

    expect(
      await resolveScopedAgentPermissionOnHost('claude', settings, {
        projectId: 'repo-proj-a',
        projectName: 'Project A',
        projectRootPath: repoRoot,
        cwd: worktreePath
      })
    ).toEqual({
      choice: 'full-access',
      source: 'project-default',
      scopeOrigin: 'project',
      scopeKey: 'repo-proj-a',
      scopeLabel: 'Project A'
    })
  })
})

describe('settings RPC persistence and partial update preservation', () => {
  it('persists scoped rules from desktop, blocks non-desktop writes, and preserves rules across unrelated mobile updates', async () => {
    const projectA = join(sandbox, 'project-a')
    await mkdir(projectA, { recursive: true })

    const dataFile = join(sandbox, 'state.json')
    const store = createSqliteTestStore(Store, { dataFile })
    const runtime = new OrcaRuntimeService(store)
    const dispatcher = new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS })

    const dispatch = (method: string, params: unknown, options: RpcDispatchStreamingOptions) =>
      dispatcher.dispatch({ id: 'req-1', authToken: 'test', method, params }, options)

    const desktopPerson: RpcDispatchStreamingOptions = {
      callerScope: { kind: 'runtime-paired', grants: [] },
      pairedDeviceId: 'desktop-1',
      clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
    }
    const mobileCaller: RpcDispatchStreamingOptions = {
      callerScope: { kind: 'mobile' },
      pairedDeviceId: 'phone-1',
      clientKind: 'mobile'
    }
    const agentCaller: RpcDispatchStreamingOptions = {
      callerScope: { kind: 'runtime-paired', grants: [] },
      pairedDeviceId: 'desktop-1',
      clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
    }

    // Paired desktop person writes project & folder rules via settings.update.
    const writeReply = await dispatch(
      'settings.update',
      {
        agentPermissionProjects: { 'proj-a': { default: 'full-access' } },
        agentPermissionFolders: { [projectA]: { overrides: { claude: 'full-access' } } }
      },
      desktopPerson
    )
    expect(writeReply).toMatchObject({
      ok: true,
      result: {
        settings: {
          agentPermissionProjects: { 'proj-a': { default: 'full-access' } },
          agentPermissionFolders: { [projectA]: { overrides: { claude: 'full-access' } } }
        }
      }
    })

    // Non-desktop callers cannot overwrite scoped permissions.
    for (const blocked of [mobileCaller, agentCaller]) {
      await expect(
        dispatch(
          'settings.update',
          { agentPermissionFolders: { [projectA]: { default: 'full-access' } } },
          blocked
        )
      ).resolves.toMatchObject({ ok: false })
    }

    // Unrelated mobile settings write MUST NOT clobber agentPermissionProjects or agentPermissionFolders.
    await expect(
      dispatch('settings.update', { compactWorktreeCards: true }, mobileCaller)
    ).resolves.toMatchObject({ ok: true })

    store.flushOrThrow()
    const saved = readPersistedState(dataFile).settings
    expect(saved.agentPermissionProjects).toEqual({ 'proj-a': { default: 'full-access' } })
    expect(saved.agentPermissionFolders).toEqual({
      [projectA]: { overrides: { claude: 'full-access' } }
    })

    // Invalid relative folder path is rejected cleanly.
    await expect(
      dispatch(
        'settings.update',
        { agentPermissionFolders: { 'relative/path': { default: 'full-access' } } },
        desktopPerson
      )
    ).resolves.toMatchObject({ ok: false })

    // settings.mutateAgentLaunch and settings.getAgentLaunch round-trip scoped rules cleanly.
    const launchReply = await dispatch(
      'settings.mutateAgentLaunch',
      { type: 'project-permission', projectId: 'proj-b', agent: 'codex', choice: 'auto' },
      desktopPerson
    )
    expect(launchReply).toMatchObject({
      ok: true,
      result: {
        settings: {
          agentPermission: {
            projects: {
              'proj-a': { default: 'full-access' },
              'proj-b': { overrides: { codex: 'auto' } }
            },
            folders: {
              [projectA]: { overrides: { claude: 'full-access' } }
            }
          }
        }
      }
    })
  })
})

describe('terminal launch wiring with folder and project overrides', () => {
  it('applies Folder A override to Folder A launches, global default to Folder B, and respects explicit chat/launch override', async () => {
    const folderA = join(sandbox, 'folder-a')
    const folderB = join(sandbox, 'folder-b')
    await mkdir(folderA, { recursive: true })
    await mkdir(folderB, { recursive: true })

    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'term-state.json') })
    store.updateSettings({
      agentPermissionDefault: 'ask',
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        [folderA]: { overrides: { claude: 'full-access' } }
      }
    })

    const host = {
      store,
      hostIdentity: 'test-host',
      toSessionOptions: () => undefined
    }

    const launchA = await resolveAgentTerminalCreateOptions(
      {
        id: 'ws-a',
        path: folderA,
        connectionId: null,
        repo: null,
        folderWorkspace: null
      },
      { startupAgent: 'claude' },
      host
    )
    const launchB = await resolveAgentTerminalCreateOptions(
      {
        id: 'ws-b',
        path: folderB,
        connectionId: null,
        repo: null,
        folderWorkspace: null
      },
      { startupAgent: 'claude' },
      host
    )
    const explicitAskInA = await resolveAgentTerminalCreateOptions(
      {
        id: 'ws-a',
        path: folderA,
        connectionId: null,
        repo: null,
        folderWorkspace: null
      },
      { startupAgent: 'claude' },
      host,
      { permissionMode: 'ask' }
    )

    expect(launchA.command).toContain('--dangerously-skip-permissions')
    expect(launchB.command).toMatch(/--permission-mode['"]?\s+['"]?default/)
    expect(explicitAskInA.command).toMatch(/--permission-mode['"]?\s+['"]?default/)
    expect(explicitAskInA.command).not.toContain('--dangerously-skip-permissions')
  })

  const createTestSessionCreates = (
    store: Store,
    resolveTargetPath: (selector: string) => string,
    claudeConfigDir?: string
  ): StructuredSessionCreates => {
    const resolveFileTarget = async (selector: string) => {
      const targetPath = resolveTargetPath(selector)
      const id = selector.slice(3)
      const baseWorktree = folderWorkspaceToWorktree({
        id,
        projectGroupId: 'default',
        name: id,
        folderPath: targetPath,
        connectionId: null,
        comment: '',
        linkedTask: null,
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0,
        createdAt: 0,
        updatedAt: 0
      })
      const executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
      return {
        worktree: {
          ...baseWorktree,
          id,
          repoId: '',
          path: targetPath,
          parentWorktreeId: null,
          childWorktreeIds: [],
          lineage: null,
          git: {
            path: targetPath,
            head: '',
            branch: '',
            isBare: false,
            isMainWorktree: false
          }
        },
        executionHostId
      }
    }
    const locations = new StructuredSessionLocations({
      getStore: () => store,
      requireStore: () => store,
      resolveFileTarget
    })
    const launchEnv = (): Record<string, string> =>
      claudeConfigDir ? { CLAUDE_CONFIG_DIR: claudeConfigDir } : {}
    const homes = new StructuredAgentAccountHomes({
      getAccounts: () => ({
        getClaudeConfigDirectory: () => claudeConfigDir ?? null,
        prepareHostAgentLaunch: async () => {}
      }),
      getCodexLaunchPreparer: () => null,
      getCodexLaunchHomeReader: () => null,
      requireStore: () => store,
      launchEnv,
      resolveWorktreePath: async (selector) => (await resolveFileTarget(selector)).worktree.path
    })
    const cliWriterGuard = new StructuredSessionCliWriterGuard({
      getAgentProviderSessionRows: () => [],
      readHookCliWriterObservation: () => null,
      createTerminalIdentityReadContext: () =>
        new TerminalIdentityReadContext({
          handles: new Map(),
          reverse: new Map(),
          leaves: new Map(),
          ptys: new Map(),
          sshTerminals: new Map(),
          capturePaneOf: () => () => ({
            tabId: null,
            paneKey: null,
            recordedAtGraphSequence: 0
          })
        }),
      getPtyForPane: () => null,
      getExistingOrchestrationDb: () => null,
      issuePtyHandle: () => '',
      getHandleForPane: () => null,
      getProcessIncarnation: () => null
    })
    return new StructuredSessionCreates({
      workspaces: {
        locations,
        requireStore: () => store,
        resolveFileTarget,
        resolveRepo: async () => {
          throw new Error('repo_not_found')
        }
      },
      accounts: {
        homes,
        prepareLaunch: async () => {},
        launchEnv
      },
      cliWriterGuard,
      cliSources: {
        rows: () => [],
        routeOf: () => 'unknown'
      },
      getCodexResumePreparer: () => null
    })
  }

  it('seeds scoped chat launch permissions and permissionOrigin for Folder A vs Folder B', async () => {
    const folderA = join(sandbox, 'chat-folder-a')
    const folderB = join(sandbox, 'chat-folder-b')
    await mkdir(folderA, { recursive: true })
    await mkdir(folderB, { recursive: true })

    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'chat-state.json') })
    store.updateSettings({
      agentPermissionDefault: 'ask',
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        [folderA]: { overrides: { claude: 'full-access' } }
      }
    })

    const creates = createTestSessionCreates(store, (selector) =>
      selector === 'id:ws-a' ? folderA : folderB
    )
    const seedA = await creates.launchSeedForWorkspace('id:ws-a', 'claude', 'chat')
    const seedB = await creates.launchSeedForWorkspace('id:ws-b', 'claude', 'chat')
    expect(seedA).toEqual({
      seedOptions: { permissionMode: 'full-access' },
      permissionOrigin: 'folder'
    })
    expect(seedB).toEqual({
      seedOptions: { permissionMode: 'ask' }
    })
  })

  it('applies scoped ask override to custom ACP agents instead of retaining global full-access seed', async () => {
    const folderA = join(sandbox, 'custom-acp-folder')
    await mkdir(folderA, { recursive: true })

    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'custom-acp-state.json') })
    store.updateSettings({
      agentPermissionDefault: 'full-access',
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        [folderA]: { default: 'ask' }
      },
      customAcpAgents: [
        {
          id: 'custom-acp-agent',
          name: 'Custom ACP Agent',
          command: process.execPath,
          args: [],
          permissionModes: {
            ask: 'default',
            'full-access': 'yolo'
          }
        }
      ]
    })

    const creates = createTestSessionCreates(store, () => folderA)
    const seed = await creates.launchSeedForWorkspace('id:ws-custom', 'custom-acp-agent', 'chat')
    expect(seed).toEqual({
      seedOptions: { permissionMode: 'ask' },
      permissionOrigin: 'folder'
    })
  })

  it('re-resolves inherited permissions against adopted subfolder hostLaunchDirectory on resume', async () => {
    const repoDir = join(sandbox, 'adopt-repo')
    const privateSub = join(repoDir, 'private')
    const claudeHome = join(sandbox, 'claude-home')
    const bucketDir = join(claudeHome, 'projects', 'private-bucket')
    await mkdir(privateSub, { recursive: true })
    await mkdir(bucketDir, { recursive: true })

    const providerSessionId = '11111111-1111-4111-8111-111111111111'
    await writeFile(
      join(bucketDir, `${providerSessionId}.jsonl`),
      `${JSON.stringify({
        type: 'user',
        cwd: privateSub,
        message: { role: 'user', content: 'resume me' }
      })}\n`,
      'utf8'
    )

    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'adopt-state.json') })
    store.updateSettings({
      agentCmdOverrides: { claude: process.execPath },
      agentPermissionDefault: 'ask',
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        [repoDir]: { default: 'full-access' },
        [privateSub]: { default: 'ask' }
      }
    })

    const creates = createTestSessionCreates(store, () => repoDir, claudeHome)
    const intent = await creates.resolveIntent({
      envelope: {
        sessionId: 'orca_session_id:adopt-test-1',
        clientOperationId: 'op-adopt-test-1'
      },
      worktree: 'id:ws-adopt',
      agent: 'claude',
      resumeFrom: { providerSessionId }
    })

    expect(intent.hostLaunchDirectory).toBe(privateSub)
    expect(intent.options?.permissionMode).toBe('ask')
    expect(intent.permissionModeOrigin).toBe('folder')
  })

  it('matches worktree startup folder rules against actual worktreePath, never leaking repo.path rules onto worktrees', async () => {
    const repoDir = join(sandbox, 'repos', 'app')
    const worktreesRoot = join(sandbox, 'worktrees', 'app')
    const worktreeDir = join(worktreesRoot, 'topic')
    await mkdir(repoDir, { recursive: true })
    await mkdir(worktreeDir, { recursive: true })

    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'wt-startup-state.json') })
    const repo = {
      id: 'repo-wt-1',
      path: repoDir,
      displayName: 'App',
      badgeColor: '#000000',
      addedAt: 0
    }
    const plans = new WorktreeStartupPlans({
      getStore: () => store,
      resolveLaunchRuntime: (targetRepo, agent, scope) =>
        resolveStartupAgentLaunchRuntime(
          store,
          scope ?? {
            id: `${targetRepo.id}::${worktreeDir}`,
            path: worktreeDir,
            connectionId: null,
            repo: targetRepo,
            folderWorkspace: null
          },
          agent
        )
    })

    // Case 1: folder rule on repoDir = full-access must NOT apply to worktreeDir (or when worktreePath is omitted).
    store.updateSettings({
      agentPermissionDefault: 'ask',
      agentPermissionOverrides: {},
      agentPermissionProjects: {},
      agentPermissionFolders: { [repoDir]: { default: 'full-access' } }
    })
    const noLeakAgent = await plans.forAgent(repo, 'claude', 'hello', undefined, {
      worktreePath: worktreeDir
    })
    const noLeakDraft = await plans.forDraft(repo, 'draft text', 'claude', undefined, {
      worktreePath: worktreeDir
    })
    const noLeakOmitted = await plans.forAgent(repo, 'claude', 'hello')
    expect(noLeakAgent.startup.command).not.toContain('--dangerously-skip-permissions')
    expect(noLeakAgent.startup.command).toMatch(/--permission-mode['"]?\s+['"]?default/)
    expect(noLeakDraft?.startup.command).not.toContain('--dangerously-skip-permissions')
    expect(noLeakOmitted.startup.command).not.toContain('--dangerously-skip-permissions')

    // Case 2: folder rule on worktreesRoot = ask DOES apply to worktreeDir over global full-access.
    store.updateSettings({
      agentPermissionDefault: 'full-access',
      agentPermissionOverrides: {},
      agentPermissionProjects: {},
      agentPermissionFolders: { [worktreesRoot]: { default: 'ask' } }
    })
    const restrictedAgent = await plans.forAgent(repo, 'claude', 'hello', undefined, {
      worktreePath: worktreeDir
    })
    const restrictedDraft = await plans.forDraft(repo, 'draft text', 'claude', undefined, {
      worktreePath: worktreeDir
    })
    expect(restrictedAgent.startup.command).not.toContain('--dangerously-skip-permissions')
    expect(restrictedAgent.startup.command).toMatch(/--permission-mode['"]?\s+['"]?default/)
    expect(restrictedDraft?.startup.command).not.toContain('--dangerously-skip-permissions')

    // Case 3: project rule on repo.id STILL applies to worktrees of that project.
    store.updateSettings({
      agentPermissionDefault: 'ask',
      agentPermissionOverrides: {},
      agentPermissionProjects: { [repo.id]: { default: 'full-access' } },
      agentPermissionFolders: {}
    })
    const projectRuleAgent = await plans.forAgent(repo, 'claude', 'hello', undefined, {
      worktreePath: worktreeDir
    })
    expect(projectRuleAgent.startup.command).toContain('--dangerously-skip-permissions')
  })

  it('resolves subfolder startupCwd permissions and matches PTY fallback when subfolder is missing', async () => {
    const repoDir = join(sandbox, 'repos', 'sub-app')
    const worktreeDir = join(sandbox, 'worktrees', 'sub-app', 'topic')
    const privateSub = join(worktreeDir, 'private')
    await mkdir(repoDir, { recursive: true })
    await mkdir(privateSub, { recursive: true })

    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'sub-cwd-state.json') })
    const repo = {
      id: 'repo-sub-1',
      path: repoDir,
      displayName: 'SubApp',
      badgeColor: '#000000',
      addedAt: 0
    }
    store.updateSettings({
      agentPermissionDefault: 'ask',
      agentPermissionOverrides: {},
      agentPermissionProjects: { [repo.id]: { default: 'full-access' } },
      agentPermissionFolders: { [privateSub]: { default: 'ask' } }
    })
    const plans = new WorktreeStartupPlans({
      getStore: () => store,
      resolveLaunchRuntime: (targetRepo, agent, scope) =>
        resolveStartupAgentLaunchRuntime(
          store,
          scope ?? {
            id: `${targetRepo.id}::${worktreeDir}`,
            path: worktreeDir,
            connectionId: null,
            repo: targetRepo,
            folderWorkspace: null
          },
          agent
        )
    })

    // Relative subfolder `private` under worktree inherits `private`'s ask rule over project full-access.
    const relSubAgent = await plans.forAgent(repo, 'claude', 'hello', undefined, {
      worktreePath: worktreeDir,
      startupCwd: 'private'
    })
    expect(relSubAgent.startup.command).not.toContain('--dangerously-skip-permissions')
    expect(relSubAgent.startup.command).toMatch(/--permission-mode['"]?\s+['"]?default/)

    // Absolute subfolder path also matches `private`'s ask rule for draft startup.
    const absSubDraft = await plans.forDraft(repo, 'draft text', 'claude', undefined, {
      worktreePath: worktreeDir,
      startupCwd: privateSub
    })
    expect(absSubDraft?.startup.command).not.toContain('--dangerously-skip-permissions')

    // Explicit per-launch permission pick still beats the subfolder rule.
    const explicitFullInPrivate = await plans.forAgent(repo, 'claude', 'hello', undefined, {
      worktreePath: worktreeDir,
      startupCwd: 'private',
      sessionOptions: { permissionMode: 'full-access' }
    })
    expect(explicitFullInPrivate.startup.command).toContain('--dangerously-skip-permissions')

    // Missing subfolder whose folder rule exists falls back to worktreeDir (matching PTY spawn fallback).
    const missingSub = join(worktreeDir, 'deleted-sub')
    store.updateSettings({
      agentPermissionDefault: 'ask',
      agentPermissionOverrides: {},
      agentPermissionProjects: { [repo.id]: { default: 'full-access' } },
      agentPermissionFolders: { [missingSub]: { default: 'ask' } }
    })
    const missingSubFallback = await plans.forAgent(repo, 'claude', 'hello', undefined, {
      worktreePath: worktreeDir,
      startupCwd: 'deleted-sub'
    })
    expect(missingSubFallback.startup.command).toContain('--dangerously-skip-permissions')
  })

  it('skips deferred second worktree startup planning when no folder permission rules exist', () => {
    expect(
      shouldDeferManagedWorktreeStartupForFolderRules({
        isFolderRepo: false,
        hasPrebuiltStartup: false,
        hasStartupTarget: true,
        agentPermissionFolders: {}
      })
    ).toBe(false)

    expect(
      shouldDeferManagedWorktreeStartupForFolderRules({
        isFolderRepo: false,
        hasPrebuiltStartup: false,
        hasStartupTarget: true,
        agentPermissionFolders: { '/worktrees/app': { default: 'ask' } }
      })
    ).toBe(true)

    expect(
      shouldDeferManagedWorktreeStartupForFolderRules({
        isFolderRepo: true,
        hasPrebuiltStartup: false,
        hasStartupTarget: true,
        agentPermissionFolders: { '/worktrees/app': { default: 'ask' } }
      })
    ).toBe(false)
  })

  it('skips deferred startup with a warning and preserves selected agent when settings disable it between plans', async () => {
    const initialAgentStartup = {
      effectiveStartup: { command: 'claude' },
      effectiveStartupFollowup: undefined,
      startupLaunchRuntime: undefined,
      effectiveCreatedWithAgent: 'claude' as const,
      effectiveDraftPaste: undefined,
      gitBashProbe: undefined,
      effectiveAppliedAgentArgs: undefined,
      effectiveAppliedExtraAgentArgs: undefined
    }

    // (a) Agent startup disabled between pass 1 and pass 2 must not throw and must skip startup with a warning.
    const disabledAgentBuild = {
      agent: vi.fn().mockRejectedValue(new Error('Selected agent is disabled.')),
      draft: vi.fn()
    }
    const disabledResult = await resolveDeferredManagedWorktreeStartup({
      args: { startupAgent: 'claude' },
      initialStartup: initialAgentStartup,
      latestSettings: { disabledTuiAgents: ['claude'] },
      build: disabledAgentBuild
    })
    expect(disabledAgentBuild.agent).not.toHaveBeenCalled()
    expect(disabledResult.startup.effectiveStartup).toBeUndefined()
    expect(disabledResult.startup.effectiveCreatedWithAgent).toBe('claude')
    expect(disabledResult.warning).toContain('disabled')

    // (b) Draft startup where agent A (claude) becomes disabled before pass 2 must NOT fall back to agent B (codex).
    const initialDraftStartup = {
      effectiveStartup: { command: 'claude' },
      effectiveStartupFollowup: undefined,
      startupLaunchRuntime: undefined,
      effectiveCreatedWithAgent: 'claude' as const,
      effectiveDraftPaste: { agent: 'claude' as const, content: 'draft' },
      gitBashProbe: undefined,
      effectiveAppliedAgentArgs: undefined,
      effectiveAppliedExtraAgentArgs: undefined
    }
    const fallbackDraftBuild = {
      agent: vi.fn(),
      draft: vi.fn().mockResolvedValue({
        agent: 'codex',
        startup: { command: 'codex' },
        draftPaste: { agent: 'codex', content: 'draft' },
        launchRuntime: new Error('unused')
      })
    }
    const disabledDraftResult = await resolveDeferredManagedWorktreeStartup({
      args: { startupDraft: 'draft' },
      initialStartup: initialDraftStartup,
      latestSettings: { disabledTuiAgents: ['claude'] },
      build: fallbackDraftBuild
    })
    expect(fallbackDraftBuild.draft).not.toHaveBeenCalled()
    expect(disabledDraftResult.startup.effectiveStartup).toBeUndefined()
    expect(disabledDraftResult.startup.effectiveDraftPaste).toBeUndefined()
    expect(disabledDraftResult.startup.effectiveCreatedWithAgent).toBe('claude')
    expect(disabledDraftResult.warning).toContain('disabled')

    // (c) Draft startup where agent A gets disabled mid-pass-2 causing builder fallback to B still discards B.
    const racedDraftResult = await resolveDeferredManagedWorktreeStartup({
      args: { startupDraft: 'draft' },
      initialStartup: initialDraftStartup,
      latestSettings: { disabledTuiAgents: [] },
      build: fallbackDraftBuild
    })
    expect(fallbackDraftBuild.draft).toHaveBeenCalledWith(
      'draft',
      'claude',
      undefined,
      expect.objectContaining({ startupDraftAgent: 'claude' })
    )
    expect(racedDraftResult.startup.effectiveStartup).toBeUndefined()
    expect(racedDraftResult.startup.effectiveDraftPaste).toBeUndefined()
    expect(racedDraftResult.startup.effectiveCreatedWithAgent).toBe('claude')
    expect(racedDraftResult.warning).toContain('disabled')
  })
})
