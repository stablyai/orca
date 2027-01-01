// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { selectRepoByIdForActiveWorkspace } from '@/store/repos/active-workspace-repository'
import { selectFileListWorktree } from '@/store/workspaces/selection/known-worktree-selection'
import { defaultFileSearchState } from '@/store/slices/editor/search/file-search-state'
import { useFileListOperationOwner } from '@/lib/files/explorer/file-explorer-operation-owner'
import { resolveTerminalWorktreeRoute } from '@/lib/workspace/ownership/terminal-worktree-route'
import { createNewTerminalTab } from '@/lib/workspace/tabs/terminal-tab-create'
import { selectWslHostUnavailableReason } from '@/runtime/hosts/wsl/wsl-host-availability'
import { selectStoppedWslHostEnvironmentId } from '@/components/wsl-host-stopped/use-stopped-wsl-host'
import { getWorktreeGitOwnerTarget } from '@/components/right-sidebar/source-control/sync/worktree-git-owner-target'
import { resolveActivePageFilesWorktreeId } from '@/components/bots/groups/use-bot-group-linked-workspace'
import { createAppCommandHandlers } from '@/app-shell/app-commands/app-command-handlers'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Project } from '#shared/project/project-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { shouldShowOpenInTerminalAction } from './file-explorer-row-action-visibility'

const GROUP_HOME_ID = 'group-home'
const GROUP_HOME_KEY = `folder:${GROUP_HOME_ID}`
const TWIN_FOLDER_ID = 'twin-folder'
const TWIN_FOLDER_KEY = `folder:${TWIN_FOLDER_ID}`
const GIT_REPO_ID = 'repo-git'
const GIT_TWIN_ID = `${GIT_REPO_ID}::/code/app`

function makeProjectGroup(overrides: Partial<ProjectGroup> & { id: string }): ProjectGroup {
  return {
    name: overrides.id,
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function makeFolder(
  overrides: Partial<FolderWorkspace> & { id: string; folderPath: string; projectGroupId: string }
): FolderWorkspace {
  return {
    name: overrides.id,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function makeRepo(overrides: Partial<Repo> & { id: string; path: string }): Repo {
  return {
    displayName: overrides.id,
    badgeColor: '#000000',
    addedAt: 1,
    ...overrides
  }
}

function makeWorktree(
  overrides: Partial<Worktree> & { id: string; repoId: string; path: string }
): Worktree {
  return {
    displayName: overrides.id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100,
    head: 'abc123',
    branch: 'main',
    isBare: false,
    isMainWorktree: true,
    ...overrides
  }
}

function makeProject(overrides: Partial<Project> & { id: string; displayName: string }): Project {
  return {
    badgeColor: '#000000',
    sourceRepoIds: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function makeWslEnv(id: string, distro: string): PublicKnownRuntimeEnvironment {
  return {
    id,
    name: distro,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [
      { id: 'ep-1', kind: 'websocket', label: 'local', endpoint: 'ws://127.0.0.1:41234' }
    ],
    preferredEndpointId: 'ep-1',
    orcadDeployment: {
      kind: 'wsl',
      distro,
      localPort: 41234,
      remotePort: 41234
    }
  }
}

function seedTwinWorkspacesWithActiveGroupHome(): void {
  const localPg = makeProjectGroup({ id: 'pg-local', executionHostId: 'local' })
  const remotePg = makeProjectGroup({ id: 'pg-remote', executionHostId: 'runtime:env-a' })
  const groupHome = makeFolder({
    id: GROUP_HOME_ID,
    projectGroupId: 'pg-local',
    folderPath: '/Users/yao/.orca/bots/group-home',
    executionHostId: 'local'
  })
  const remoteTwinFolder = makeFolder({
    id: TWIN_FOLDER_ID,
    projectGroupId: 'pg-remote',
    folderPath: '/shared/project',
    executionHostId: 'runtime:env-a'
  })
  const localTwinFolder = makeFolder({
    id: TWIN_FOLDER_ID,
    projectGroupId: 'pg-local',
    folderPath: '/shared/project',
    executionHostId: 'local'
  })
  const localRepo = makeRepo({
    id: GIT_REPO_ID,
    path: '/code/app',
    displayName: 'app-local',
    executionHostId: 'local'
  })
  const remoteRepo = makeRepo({
    id: GIT_REPO_ID,
    path: '/code/app',
    displayName: 'app-remote',
    executionHostId: 'runtime:env-a'
  })
  const localWt = makeWorktree({
    id: GIT_TWIN_ID,
    repoId: GIT_REPO_ID,
    path: '/code/app',
    hostId: 'local'
  })
  const remoteWt = makeWorktree({
    id: GIT_TWIN_ID,
    repoId: GIT_REPO_ID,
    path: '/code/app',
    hostId: 'runtime:env-a',
    runtimeOwnerEnvironmentId: 'env-a'
  })

  useAppStore.setState({
    activeWorktreeId: GROUP_HOME_KEY,
    activeWorkspaceExecutionHostId: 'local',
    activeRepoId: null,
    projectGroups: [remotePg, localPg],
    folderWorkspaces: [remoteTwinFolder, groupHome, localTwinFolder],
    repos: [localRepo, remoteRepo],
    worktreesByRepo: { [GIT_REPO_ID]: [localWt, remoteWt] }
  })
}

afterEach(() => {
  publishBots([], undefined, 'local')
  publishBotGroups([], 'local')
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.restoreAllMocks()
})

describe('scoped host actions and integrations for bot group file explorer', () => {
  it('resolves repository metadata on targetHostId when twin SSH repos share an id', () => {
    const repoA = makeRepo({
      id: 'repo-ssh',
      path: '/srv/a/app',
      displayName: 'app-a',
      connectionId: 'ssh-a',
      executionHostId: 'ssh:ssh-a'
    })
    const repoB = makeRepo({
      id: 'repo-ssh',
      path: '/srv/b/app',
      displayName: 'app-b',
      connectionId: 'ssh-b',
      executionHostId: 'ssh:ssh-b'
    })
    const state = {
      repos: [repoA, repoB],
      activeRepoId: null,
      activeWorkspaceExecutionHostId: 'local' as const
    }

    // Without hostId, catalog map retains the last entry (repoB).
    expect(selectRepoByIdForActiveWorkspace(state, 'repo-ssh')?.connectionId).toBe('ssh-b')
    // With explicit targetHostId, host A's repo and connectionId are selected.
    expect(selectRepoByIdForActiveWorkspace(state, 'repo-ssh', 'ssh:ssh-a')?.connectionId).toBe(
      'ssh-a'
    )
    expect(selectRepoByIdForActiveWorkspace(state, 'repo-ssh', 'ssh:ssh-b')?.connectionId).toBe(
      'ssh-b'
    )
  })

  it('hides Open in Terminal when placementWorkspaceId differs from the browsed workspace', () => {
    const dirNode: TreeNode = {
      name: 'src',
      path: '/code/app/src',
      relativePath: 'src',
      isDirectory: true,
      depth: 0
    }
    const fileNode: TreeNode = {
      name: 'index.ts',
      path: '/code/app/src/index.ts',
      relativePath: 'src/index.ts',
      isDirectory: false,
      depth: 1
    }

    expect(shouldShowOpenInTerminalAction(dirNode, GROUP_HOME_KEY, GIT_TWIN_ID)).toBe(false)
    expect(shouldShowOpenInTerminalAction(dirNode, GIT_TWIN_ID, GIT_TWIN_ID)).toBe(true)
    expect(shouldShowOpenInTerminalAction(dirNode)).toBe(true)
    expect(shouldShowOpenInTerminalAction(fileNode, GIT_TWIN_ID, GIT_TWIN_ID)).toBe(false)
  })

  it('resolves terminal routes and tab creation unambiguously when scoped hostId is supplied for twin folders', () => {
    seedTwinWorkspacesWithActiveGroupHome()
    const state = useAppStore.getState()

    expect(resolveTerminalWorktreeRoute(state, TWIN_FOLDER_KEY)).toBeNull()
    expect(resolveTerminalWorktreeRoute(state, TWIN_FOLDER_KEY, 'local')).toEqual({
      runtimeEnvironmentId: null
    })
    expect(resolveTerminalWorktreeRoute(state, TWIN_FOLDER_KEY, 'runtime:env-a')).toEqual({
      runtimeEnvironmentId: 'env-a'
    })

    const createTab = vi.fn()
    useAppStore.setState({ createTab })
    const unscopedSettled = vi.fn()
    createNewTerminalTab(TWIN_FOLDER_KEY, undefined, {
      startupCwd: '/shared/project/sub',
      onSettled: unscopedSettled
    })
    expect(createTab).not.toHaveBeenCalled()
    expect(unscopedSettled).toHaveBeenCalledWith(false)

    const scopedSettled = vi.fn()
    createNewTerminalTab(TWIN_FOLDER_KEY, undefined, {
      startupCwd: '/shared/project/sub',
      executionHostId: 'local',
      onSettled: scopedSettled
    })
    expect(createTab).toHaveBeenCalledWith(
      TWIN_FOLDER_KEY,
      undefined,
      undefined,
      expect.objectContaining({ startupCwd: '/shared/project/sub' })
    )
    expect(scopedSettled).toHaveBeenCalledWith(true)
  })

  it('scopes WSL availability and stopped-host status to targetHostId on twin folders', () => {
    const wslPg = makeProjectGroup({ id: 'pg-wsl', executionHostId: 'runtime:wsl-1' })
    const localPg = makeProjectGroup({ id: 'pg-local', executionHostId: 'local' })
    const wslFolder = makeFolder({
      id: TWIN_FOLDER_ID,
      projectGroupId: 'pg-wsl',
      folderPath: '/home/dev/proj',
      executionHostId: 'runtime:wsl-1'
    })
    const localFolder = makeFolder({
      id: TWIN_FOLDER_ID,
      projectGroupId: 'pg-local',
      folderPath: '/Users/yao/proj',
      executionHostId: 'local'
    })

    useAppStore.setState({
      projectGroups: [wslPg, localPg],
      // List WSL twin first so unscoped lookups pick runtime:wsl-1.
      folderWorkspaces: [wslFolder, localFolder],
      runtimeEnvironments: [makeWslEnv('wsl-1', 'Ubuntu')],
      wslHostStatuses: {
        'wsl-1': {
          environmentId: 'wsl-1',
          distro: 'Ubuntu',
          state: 'distro-stopped',
          detail: null
        }
      },
      wslHostServerFiles: 'present',
      wslBridgeOffline: false
    })

    const stoppedState = useAppStore.getState()
    expect(selectStoppedWslHostEnvironmentId(stoppedState, TWIN_FOLDER_KEY, 'local')).toBeNull()
    expect(selectStoppedWslHostEnvironmentId(stoppedState, TWIN_FOLDER_KEY, 'runtime:wsl-1')).toBe(
      'wsl-1'
    )

    useAppStore.setState({ wslHostServerFiles: 'missing' })
    const unavailableState = useAppStore.getState()
    expect(selectWslHostUnavailableReason(unavailableState, TWIN_FOLDER_KEY, 'local')).toBeNull()
    expect(selectWslHostUnavailableReason(unavailableState, TWIN_FOLDER_KEY, 'runtime:wsl-1')).toBe(
      'server-files-missing'
    )
  })

  it('preserves explicit host for twin-ID Git worktrees in name-filter listing and owner lookups', () => {
    seedTwinWorkspacesWithActiveGroupHome()
    const state = useAppStore.getState()

    expect(selectFileListWorktree(state, GIT_TWIN_ID, 'runtime:env-a')?.hostId).toBe(
      'runtime:env-a'
    )
    expect(selectFileListWorktree(state, GIT_TWIN_ID, 'local')?.hostId).toBe('local')

    const { result: remoteOwner } = renderHook(() =>
      useFileListOperationOwner(GIT_TWIN_ID, 'runtime:env-a')
    )
    expect(remoteOwner.current).toEqual({
      kind: 'runtime',
      environmentId: 'env-a',
      executionHostId: 'runtime:env-a'
    })

    const { result: localOwner } = renderHook(() => useFileListOperationOwner(GIT_TWIN_ID, 'local'))
    expect(localOwner.current).toEqual({ kind: 'local' })
  })

  it('scopes getWorktreeGitOwnerTarget by explicit hostId for twin-ID Git worktrees', () => {
    seedTwinWorkspacesWithActiveGroupHome()

    expect(getWorktreeGitOwnerTarget(GIT_TWIN_ID)).toBeNull()
    expect(getWorktreeGitOwnerTarget(GIT_TWIN_ID, 'local')).toEqual({ kind: 'local' })
    expect(getWorktreeGitOwnerTarget(GIT_TWIN_ID, 'runtime:env-a')).toEqual({
      kind: 'environment',
      environmentId: 'env-a'
    })
  })

  it('forwards the linked project workspace from global Files and Search shortcuts on a bot group page', () => {
    const repo = makeRepo({
      id: 'repo-proj',
      path: '/code/proj',
      displayName: 'proj',
      executionHostId: 'local'
    })
    const linkedWt = makeWorktree({
      id: 'repo-proj::/code/proj',
      repoId: 'repo-proj',
      path: '/code/proj',
      hostId: 'local'
    })
    const project = makeProject({
      id: 'proj-1',
      displayName: 'Project One',
      sourceRepoIds: ['repo-proj']
    })
    const bot: Bot = {
      id: 'bot-1',
      name: 'Bot One',
      hostId: 'local',
      folder: 'bot-1',
      folderWorkspaceId: 'fw-bot-1',
      projectId: 'proj-1',
      agent: 'claude',
      avatar: null,
      paused: false,
      notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
      members: [],
      slack: null,
      linear: null,
      github: null,
      chatSessionId: 'chat-1',
      createdAt: 1,
      updatedAt: 1
    }
    const group: BotGroup = {
      id: 'group-1',
      name: 'Group One',
      hostId: 'local',
      revision: 1,
      folder: 'group-home',
      folderWorkspaceId: GROUP_HOME_ID,
      createdAt: 1,
      members: [{ botId: 'bot-1', sessionId: 'sess-1' }],
      replyMode: { kind: 'all' }
    }
    publishBots([bot], undefined, 'local')
    publishBotGroups([group], 'local')

    const initialActiveView = useAppStore.getInitialState().activeView
    useAppStore.setState({
      activeView: initialActiveView,
      activeWorktreeId: GROUP_HOME_KEY,
      activeWorkspaceExecutionHostId: 'local',
      projects: [project],
      repos: [repo],
      worktreesByRepo: { 'repo-proj': [linkedWt] },
      fileSearchStateByWorktree: {
        [linkedWt.id]: {
          ...defaultFileSearchState(),
          active: true,
          query: 'stale-query'
        },
        [GROUP_HOME_KEY]: {
          ...defaultFileSearchState(),
          active: true,
          query: 'group-home-query'
        }
      }
    })

    expect(resolveActivePageFilesWorktreeId()).toBe(linkedWt.id)

    const store = useAppStore.getState()
    const handlers = createAppCommandHandlers({
      activeView: initialActiveView,
      activeWorktreeId: GROUP_HOME_KEY,
      actions: {
        toggleSidebar: store.toggleSidebar,
        toggleRightSidebar: store.toggleRightSidebar,
        setRightSidebarOpen: store.setRightSidebarOpen,
        setRightSidebarTab: store.setRightSidebarTab,
        showRightSidebarFiles: store.showRightSidebarFiles,
        showRightSidebarSearch: store.showRightSidebarSearch,
        openDiffNotesSendMenuForActiveWorktree: store.openDiffNotesSendMenuForActiveWorktree
      },
      floatingWorkspaceShortcutsActive: false,
      floatingTerminalOpen: false,
      floatingVisibleTabCount: 0,
      keybindings: store.keybindings,
      openFloatingWorkspaceMaximized: () => {},
      pluginCommands: [],
      setFloatingTerminalOpen: () => {},
      terminalShortcutPolicy: undefined,
      workspaceChromeActive: true
    })

    expect(handlers.get('sidebar.explorer.toggle')?.()).toBe(true)
    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_HOME_KEY)
    expect(useAppStore.getState().fileSearchStateByWorktree[linkedWt.id]?.query).toBe('')
    expect(useAppStore.getState().fileSearchStateByWorktree[linkedWt.id]?.active).toBe(false)
    expect(useAppStore.getState().fileSearchStateByWorktree[GROUP_HOME_KEY]?.query).toBe(
      'group-home-query'
    )

    const beforeFocus =
      useAppStore.getState().fileSearchStateByWorktree[linkedWt.id]?.focusRequestId ?? 0
    expect(handlers.get('sidebar.search.toggle')?.()).toBe(true)
    expect(useAppStore.getState().activeWorktreeId).toBe(GROUP_HOME_KEY)
    expect(useAppStore.getState().fileSearchStateByWorktree[linkedWt.id]?.focusRequestId).toBe(
      beforeFocus + 1
    )

    // Ordinary non-group workspace still targets activeWorktreeId.
    useAppStore.setState({ activeWorktreeId: linkedWt.id })
    expect(resolveActivePageFilesWorktreeId()).toBe(linkedWt.id)
  })

  it('captures unambiguous operation provenance for Markdown previews on twin Git worktrees and folders without an open source tab', () => {
    seedTwinWorkspacesWithActiveGroupHome()
    const store = useAppStore.getState()

    // Twin Git worktree with no open source tab.
    expect(
      store.openMarkdownPreview(
        {
          filePath: '/code/app/README.md',
          relativePath: 'README.md',
          worktreeId: GIT_TWIN_ID,
          runtimeEnvironmentId: null,
          language: 'markdown'
        },
        { placementWorkspaceId: GROUP_HOME_KEY, executionHostId: 'local' }
      )
    ).toBe(true)
    const gitPreview = useAppStore
      .getState()
      .openFiles.find((file) => file.worktreeId === GIT_TWIN_ID && file.mode === 'markdown-preview')
    expect(gitPreview).toBeDefined()
    if (gitPreview) {
      const proven = useAppStore.getState().acquireEditorFileOperationProvenance(gitPreview)
      expect(proven.operationProvenance.generation.route.executionHostId).toBe('local')
      expect(proven.operationProvenance.generation.route.runtimeEnvironmentId).toBeNull()
    }
    expect(useAppStore.getState().activeFileIdByWorktree[GROUP_HOME_KEY]).toBe(gitPreview?.id)
    expect(useAppStore.getState().activeFileIdByWorktree[GIT_TWIN_ID]).toBeUndefined()

    // Twin folder with no open source tab.
    expect(
      useAppStore.getState().openMarkdownPreview(
        {
          filePath: '/shared/project/NOTES.md',
          relativePath: 'NOTES.md',
          worktreeId: TWIN_FOLDER_KEY,
          runtimeEnvironmentId: null,
          language: 'markdown'
        },
        { placementWorkspaceId: GROUP_HOME_KEY, executionHostId: 'local' }
      )
    ).toBe(true)
    const folderPreview = useAppStore
      .getState()
      .openFiles.find(
        (file) => file.worktreeId === TWIN_FOLDER_KEY && file.mode === 'markdown-preview'
      )
    expect(folderPreview).toBeDefined()
    if (folderPreview) {
      const proven = useAppStore.getState().acquireEditorFileOperationProvenance(folderPreview)
      expect(proven.operationProvenance.generation.route.executionHostId).toBe('local')
      expect(proven.operationProvenance.generation.route.runtimeEnvironmentId).toBeNull()
    }
    expect(useAppStore.getState().activeFileIdByWorktree[GROUP_HOME_KEY]).toBe(folderPreview?.id)
    expect(useAppStore.getState().activeFileIdByWorktree[TWIN_FOLDER_KEY]).toBeUndefined()
  })
})
