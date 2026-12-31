import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { folderWorkspaceToWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { Store } from '../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../persistence/persistence-test-harness'
import { TerminalIdentityReadContext } from '../runtime/terminal/query/terminal-identity-read-context'
import { resolveManagedWorktreeCreateStartup } from '../runtime/workspaces/startup/managed-worktree-create-startup'
import { createRuntimeFolderWorktree } from '../runtime/workspaces/creation/runtime-folder-worktree-create'
import { startRuntimeFolderWorktreeSetupTerminals } from '../runtime/workspaces/creation/runtime-folder-worktree-setup'
import type { TerminalCreateOptions } from '../runtime/terminal/launch/terminal-create-options'
import { assemblePtySpawnLaunchOptions } from '../ipc/pty/spawn/spawn-options-assembly'
import { call as callStructuredRpc } from '../runtime/rpc/methods/structured-sessions/protocol/structured-agent-session-rpc.test-fixture'
import { WorktreeStartupPlans } from '../runtime/workspaces/startup/worktree-startup-plans'
import { resolveStartupAgentLaunchRuntime } from '../runtime/terminal/launch/agent-launch-scope-runtime'
import { RuntimeMobileTerminalCommands } from '../runtime/terminal/launch/mobile-terminal-startup'
import { MobileTerminalCreateRuns } from '../runtime/terminal/launch/mobile-terminal-create-runs'
import type { OwnedMobileTerminals } from '../runtime/terminal/launch/owned-mobile-terminals'
import { StructuredAgentAccountHomes } from '../runtime/session-tabs/chat/structured-session-account-home'
import { StructuredSessionCliWriterGuard } from '../runtime/session-tabs/chat/structured-session-cli-writer-guard'
import { StructuredSessionCreates } from '../runtime/session-tabs/chat/structured-session-creates'
import { StructuredSessionLocations } from '../runtime/session-tabs/chat/structured-session-locations'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock('../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))

let sandbox: string

beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-scoped-wiring-')))
})

afterEach(async () => {
  await closeTestStores()
  await rm(sandbox, { recursive: true, force: true })
})

function createTestSessionCreates(store: Store, pathBySelector: (selector: string) => string) {
  const resolveFileTarget = async (selector: string) => {
    const targetPath = pathBySelector(selector)
    const id = selector.replace(/^id:/, '')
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
  const launchEnv = (): Record<string, string> => ({})
  const homes = new StructuredAgentAccountHomes({
    getAccounts: () => ({
      getClaudeConfigDirectory: () => null,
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

describe('scoped permission launch wiring for folder drafts and createSupport RPC', () => {
  it('does not forward discarded startupAgentArgs on folder project draft launches across normal and setup branches', async () => {
    const repoDir = join(sandbox, 'folder-proj')
    const taskDir = join(repoDir, 'task-restricted')
    await mkdir(taskDir, { recursive: true })

    const store = createSqliteTestStore(Store, {
      dataFile: join(sandbox, 'folder-draft-state.json')
    })
    const repo = {
      id: 'repo-folder-1',
      path: repoDir,
      displayName: 'Folder Proj',
      badgeColor: '#000000',
      addedAt: 0,
      kind: 'folder' as const
    }
    store.addRepo(repo)
    store.updateSettings({
      defaultTuiAgent: 'claude',
      agentPermissionDefault: 'ask',
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        [repoDir]: { default: 'full-access' },
        [taskDir]: { default: 'ask' }
      }
    })

    const plans = new WorktreeStartupPlans({
      getStore: () => store,
      resolveLaunchRuntime: (targetRepo, agent, scope) =>
        resolveStartupAgentLaunchRuntime(
          store,
          scope ?? {
            id: `${targetRepo.id}::${repoDir}`,
            path: repoDir,
            connectionId: null,
            repo: targetRepo,
            folderWorkspace: null
          },
          agent
        )
    })

    // Draft with NO requested agent carries startupAgentArgs with a bypass flag; planner discards it.
    const unmatchedDraftArgs = {
      startupDraft: 'Investigate',
      startupAgentArgs: '--dangerously-skip-permissions'
    }
    const unmatchedPlanned = await resolveManagedWorktreeCreateStartup(
      unmatchedDraftArgs,
      store.getSettings(),
      {
        agent: (agent, prompt, preferences, inputs) =>
          plans.forAgent(repo, agent, prompt, preferences, { ...inputs, worktreePath: repoDir }),
        draft: (draft, requestedAgent, launchSource, inputs) =>
          plans.forDraft(repo, draft, requestedAgent, launchSource, {
            ...inputs,
            worktreePath: repoDir
          })
      }
    )
    expect(unmatchedPlanned.effectiveAppliedAgentArgs).toBeUndefined()
    expect(unmatchedPlanned.effectiveStartup?.command).toContain('--dangerously-skip-permissions')

    // Forward through createRuntimeFolderWorktree (direct branch) into spawn assembly under taskDir (ask).
    const capturedDirectCalls: TerminalCreateOptions[] = []
    await createRuntimeFolderWorktree({
      request: {
        repoSelector: repo.id,
        name: 'task-restricted',
        ...unmatchedDraftArgs
      },
      repo,
      startup: unmatchedPlanned.effectiveStartup,
      startupFollowup: unmatchedPlanned.effectiveStartupFollowup,
      startupLaunchRuntime: unmatchedPlanned.startupLaunchRuntime,
      startupAppliedAgentArgs: unmatchedPlanned.effectiveAppliedAgentArgs,
      startupAppliedExtraAgentArgs: unmatchedPlanned.effectiveAppliedExtraAgentArgs,
      createdWithAgent: unmatchedPlanned.effectiveCreatedWithAgent,
      draftPaste: unmatchedPlanned.effectiveDraftPaste,
      deps: {
        store,
        terminals: {
          canSpawn: true,
          createTerminal: async (selector, options) => {
            capturedDirectCalls.push({ ...options })
            return {
              handle: 'h-direct',
              tabId: 't-1',
              paneKey: 'p-1',
              ptyId: 'pty-1',
              worktreeId: selector.replace(/^id:/, ''),
              title: null
            }
          },
          pasteDraft: () => {},
          sendFollowup: () => {},
          provision: async () => ({ setupSpawned: false, setupTerminalHandle: null }),
          activate: () => {}
        },
        invalidateResolvedWorktrees: () => {},
        notifyWorktreesChanged: () => {},
        emitCreated: () => {},
        activate: () => {}
      }
    })
    expect(capturedDirectCalls).toHaveLength(1)
    expect(capturedDirectCalls[0]).not.toHaveProperty('agentArgs')

    // Forward through setup branch (startRuntimeFolderWorktreeSetupTerminals) as well.
    const capturedSetupCalls: TerminalCreateOptions[] = []
    await startRuntimeFolderWorktreeSetupTerminals({
      request: {
        repoSelector: repo.id,
        name: 'task-restricted',
        ...unmatchedDraftArgs
      },
      repo,
      worktree: {
        ...folderWorkspaceToWorktree({
          id: `${repo.id}::${taskDir}`,
          projectGroupId: repo.id,
          name: 'task-restricted',
          folderPath: taskDir,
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
        }),
        repoId: repo.id
      },
      prepared: {
        setup: {
          runnerScriptPath: join(repoDir, 'setup.sh'),
          envVars: {}
        },
        effectiveDecision: 'run',
        lacksApproval: false,
        hookFound: true,
        shouldRunSetup: true,
        didStartInProcessSetupHook: false
      },
      startup: unmatchedPlanned.effectiveStartup,
      startupFollowup: unmatchedPlanned.effectiveStartupFollowup,
      startupLaunchRuntime: unmatchedPlanned.startupLaunchRuntime,
      startupAppliedAgentArgs: unmatchedPlanned.effectiveAppliedAgentArgs,
      startupAppliedExtraAgentArgs: unmatchedPlanned.effectiveAppliedExtraAgentArgs,
      createdWithAgent: unmatchedPlanned.effectiveCreatedWithAgent,
      draftPaste: unmatchedPlanned.effectiveDraftPaste,
      terminals: {
        canSpawn: true,
        createTerminal: async (selector, options) => {
          capturedSetupCalls.push({ ...options })
          return {
            handle: 'h-setup',
            tabId: 't-2',
            paneKey: 'p-2',
            ptyId: 'pty-2',
            worktreeId: selector.replace(/^id:/, ''),
            title: null
          }
        },
        pasteDraft: () => {},
        sendFollowup: () => {},
        provision: async () => ({ setupSpawned: true, setupTerminalHandle: 'h-setup-runner' }),
        activate: () => {}
      }
    })
    expect(capturedSetupCalls).toHaveLength(1)
    expect(capturedSetupCalls[0]).not.toHaveProperty('agentArgs')

    // Reconcile both direct and setup terminal launches at spawn in taskDir -> must enforce ask.
    for (const captured of [capturedDirectCalls[0]!, capturedSetupCalls[0]!]) {
      const assembled = await assemblePtySpawnLaunchOptions({
        args: { cols: 80, rows: 24, launchAgent: 'claude' },
        env: {},
        envToDelete: [],
        launchCommand: captured.command,
        cwd: taskDir,
        isDaemonHostSpawn: true,
        preAdoptedStablePane: false,
        isNewSession: true,
        codexRuntime: 'host',
        expectedWslDistro: null,
        requestedAgentTeamsPath: undefined,
        selectedCodexHomePath: null,
        shellOverride: undefined,
        paneKey: null,
        sessionId: undefined,
        spawnIntent: undefined,
        authoredAgentArgs: captured.agentArgs,
        extraAgentArgs: captured.extraAgentArgs,
        getSettings: () => store.getSettings(),
        store,
        claudeAuth: null
      })
      expect(assembled.spawnOptions.command).not.toContain('--dangerously-skip-permissions')
      expect(assembled.spawnOptions.command).toMatch(/--permission-mode['"]?\s+['"]?default/)
    }

    // When requestedAgent matches the planned agent, startupAgentArgs IS applied and forwarded.
    const matchedPlanned = await resolveManagedWorktreeCreateStartup(
      {
        startupDraft: 'Investigate',
        startupDraftAgent: 'claude',
        startupAgentArgs: '--permission-mode acceptEdits'
      },
      store.getSettings(),
      {
        agent: (agent, prompt, preferences, inputs) =>
          plans.forAgent(repo, agent, prompt, preferences, { ...inputs, worktreePath: repoDir }),
        draft: (draft, requestedAgent, launchSource, inputs) =>
          plans.forDraft(repo, draft, requestedAgent, launchSource, {
            ...inputs,
            worktreePath: repoDir
          })
      }
    )
    expect(matchedPlanned.effectiveAppliedAgentArgs).toBe('--permission-mode acceptEdits')
  })

  it('threads launchCwd through agentSession.createSupport RPC for canonical subfolder permission seeds', async () => {
    const repoDir = join(sandbox, 'support-repo')
    const restrictedSub = join(repoDir, 'restricted')
    await mkdir(restrictedSub, { recursive: true })

    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'support-state.json') })
    store.updateSettings({
      agentPermissionDefault: 'full-access',
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        [restrictedSub]: { default: 'ask' }
      }
    })

    const creates = createTestSessionCreates(store, () => repoDir)
    const runtimeOverrides = {
      parts: {
        chatHost: {
          getStructuredAgentSessionCreateSupport: async () => ({ supported: true }),
          structuredAgentSessionLaunchSeedForWorkspace: (
            worktree: string,
            agent: string,
            source?: 'chat' | 'configured',
            options?: { resumeFrom?: boolean; overrideCwd?: string }
          ) => creates.launchSeedForWorkspace(worktree, agent, source, options),
          structuredAgentSessionLaunchSeedOptions: (
            agent: string,
            source?: 'chat' | 'configured'
          ) => creates.launchSeedOptions(agent, source)
        }
      }
    }

    const supportReply = await callStructuredRpc(
      'agentSession.createSupport',
      {
        worktree: 'id:ws-support',
        agent: 'claude',
        launchCwd: `  ${restrictedSub}  `
      },
      undefined,
      runtimeOverrides
    )
    expect(supportReply).toMatchObject({
      ok: true,
      result: {
        supported: true,
        seedOptions: { permissionMode: 'ask' },
        permissionOrigin: 'folder'
      }
    })

    // Without launchCwd, workspace root gets global full-access.
    const rootReply = await callStructuredRpc(
      'agentSession.createSupport',
      {
        worktree: 'id:ws-support',
        agent: 'claude'
      },
      undefined,
      runtimeOverrides
    )
    expect(rootReply).toMatchObject({
      ok: true,
      result: {
        supported: true,
        seedOptions: { permissionMode: 'full-access' }
      }
    })
  })

  it.skipIf(process.platform === 'win32')(
    'canonicalizes symlinked launchCwd in agentSession.createSupport before matching folder rules',
    async () => {
      const repoDir = join(sandbox, 'support-symlink-repo')
      const realRestricted = join(sandbox, 'support-real-restricted')
      const symlinkSub = join(repoDir, 'link-to-restricted')
      await mkdir(repoDir, { recursive: true })
      await mkdir(realRestricted, { recursive: true })
      await symlink(realRestricted, symlinkSub)

      const store = createSqliteTestStore(Store, {
        dataFile: join(sandbox, 'support-symlink-state.json')
      })
      store.updateSettings({
        agentPermissionDefault: 'full-access',
        agentPermissionOverrides: {},
        agentPermissionFolders: {
          [realRestricted]: { default: 'ask' }
        }
      })

      const creates = createTestSessionCreates(store, () => repoDir)
      const runtimeOverrides = {
        parts: {
          chatHost: {
            getStructuredAgentSessionCreateSupport: async () => ({ supported: true }),
            structuredAgentSessionLaunchSeedForWorkspace: (
              worktree: string,
              agent: string,
              source?: 'chat' | 'configured',
              options?: { resumeFrom?: boolean; overrideCwd?: string }
            ) => creates.launchSeedForWorkspace(worktree, agent, source, options),
            structuredAgentSessionLaunchSeedOptions: (
              agent: string,
              source?: 'chat' | 'configured'
            ) => creates.launchSeedOptions(agent, source)
          }
        }
      }

      const symlinkReply = await callStructuredRpc(
        'agentSession.createSupport',
        {
          worktree: 'id:ws-support-symlink',
          agent: 'claude',
          launchCwd: symlinkSub
        },
        undefined,
        runtimeOverrides
      )
      expect(symlinkReply).toMatchObject({
        ok: true,
        result: {
          supported: true,
          seedOptions: { permissionMode: 'ask' },
          permissionOrigin: 'folder'
        }
      })
    }
  )

  it('preserves explicit null appliedAgentArgs from agent startup so configured default permission args do not bypass folder rules', async () => {
    const restrictedDir = join(sandbox, 'null-args-restricted')
    await mkdir(restrictedDir, { recursive: true })

    const store = createSqliteTestStore(Store, {
      dataFile: join(sandbox, 'null-args-state.json')
    })
    store.updateSettings({
      agentPermissionDefault: 'full-access',
      agentPermissionOverrides: {},
      agentDefaultArgs: { claude: '--dangerously-skip-permissions' },
      agentPermissionFolders: {
        [restrictedDir]: { default: 'ask' }
      }
    })

    const planned = await resolveManagedWorktreeCreateStartup(
      {
        startupAgent: 'claude',
        startupAgentArgs: null
      },
      store.getSettings(),
      {
        agent: async () => ({
          agent: 'claude',
          startup: {
            command: "claude '--dangerously-skip-permissions'",
            launchAgent: 'claude'
          },
          appliedAgentArgs: null,
          launchRuntime: new Error('unused')
        }),
        draft: async () => null
      }
    )
    expect(planned.effectiveAppliedAgentArgs).toBeNull()

    const assembled = await assemblePtySpawnLaunchOptions({
      args: { cols: 80, rows: 24, launchAgent: 'claude' },
      env: {},
      envToDelete: [],
      launchCommand: planned.effectiveStartup?.command,
      cwd: restrictedDir,
      isDaemonHostSpawn: true,
      preAdoptedStablePane: false,
      isNewSession: true,
      codexRuntime: 'host',
      expectedWslDistro: null,
      requestedAgentTeamsPath: undefined,
      selectedCodexHomePath: null,
      shellOverride: undefined,
      paneKey: null,
      sessionId: undefined,
      spawnIntent: undefined,
      authoredAgentArgs: planned.effectiveAppliedAgentArgs,
      extraAgentArgs: planned.effectiveAppliedExtraAgentArgs,
      getSettings: () => store.getSettings(),
      store: undefined,
      claudeAuth: null
    })
    expect(assembled.spawnOptions.command).not.toContain('--dangerously-skip-permissions')
    expect(assembled.spawnOptions.command).toMatch(/--permission-mode['"]?\s+['"]?default/)
  })

  it('resolves requested nested cwd in mobile terminal creation before saving launchConfig', async () => {
    const repoDir = join(sandbox, 'mobile-repo')
    const privateDir = join(repoDir, 'private')
    await mkdir(privateDir, { recursive: true })

    const store = createSqliteTestStore(Store, {
      dataFile: join(sandbox, 'mobile-cwd-state.json')
    })
    const repo = {
      id: 'repo-mobile-1',
      path: repoDir,
      displayName: 'Mobile Repo',
      badgeColor: '#000000',
      addedAt: 0
    }
    store.addRepo(repo)
    store.updateSettings({
      agentPermissionDefault: 'ask',
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        [repoDir]: { default: 'full-access' },
        [privateDir]: { default: 'ask' }
      }
    })

    const workspace = {
      id: `${repo.id}::${repoDir}`,
      path: repoDir,
      connectionId: null,
      repo,
      folderWorkspace: null
    }
    const commands = new RuntimeMobileTerminalCommands({
      getStore: () => store,
      resolveAgentLaunchRuntime: () => ({
        platform: process.platform,
        pty: { shellOverride: undefined, terminalWindowsWslDistro: null }
      })
    })

    const capturedCreates: Parameters<OwnedMobileTerminals['create']>[3][] = []
    const runs = new MobileTerminalCreateRuns(
      {
        getStore: () => store,
        getNotifier: () => null,
        captureReadyGraphEpoch: () => 1,
        assertStableReadyGraph: () => {},
        resolveLaunchScope: async () => workspace,
        hydrateTabList: () => {},
        getSnapshot: () => undefined,
        getAvailableWindowId: () => null
      },
      {
        commands,
        chatForks: {
          create: async () => {
            throw new Error('unused')
          }
        },
        ownedTerminals: {
          create: async (_list, _activate, _afterTabId, options) => {
            capturedCreates.push(options)
            return {
              tab: {
                type: 'terminal',
                id: 'tab-1',
                parentTabId: 'tab-1',
                leafId: 'leaf-1',
                title: 'Claude',
                status: 'ready',
                terminal: 'pty-1',
                isActive: true
              },
              publicationEpoch: 'epoch-1',
              snapshotVersion: 1
            }
          }
        },
        surfaces: {
          publishPending: () => null,
          waitFor: async () => {
            throw new Error('unused')
          },
          find: () => null
        },
        rescue: {
          deliverPendingStartupCommand: () => {},
          findRegisteredPty: () => null,
          hasLiveShell: () => false
        },
        tabMoves: {
          tabOfRow: () => undefined
        },
        pendingCreates: new Map()
      }
    )

    await runs.run(`id:${workspace.id}`, { agent: 'claude', cwd: 'private' })
    expect(capturedCreates).toHaveLength(1)
    const created = capturedCreates[0]!
    expect(created.cwd).toBe(privateDir)
    expect(created.command).not.toContain('--dangerously-skip-permissions')
    expect(created.command).toMatch(/--permission-mode['"]?\s+['"]?default/)
    expect(created.launchConfig?.agentArgs).not.toContain('--dangerously-skip-permissions')
    expect(created.launchConfig?.agentArgs).toMatch(/--permission-mode['"]?\s+['"]?default/)
    expect(created.launchConfig?.agentCommand).not.toContain('--dangerously-skip-permissions')
    expect(created.launchConfig?.agentCommand).toMatch(/--permission-mode['"]?\s+['"]?default/)
  })
})
