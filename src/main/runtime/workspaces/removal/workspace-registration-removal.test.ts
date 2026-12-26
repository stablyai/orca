import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeWorktreeRemovalTarget } from '../catalog/runtime-worktree-selection'

vi.mock('./runtime-worktree-removal-target', () => ({
  assertRuntimeWorktreeRemovalTargetUnchanged: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('../../../workspaces/removal/folder-workspace-archive-hook', () => ({
  gateFolderWorkspaceRemovalOnArchiveHook: vi.fn().mockResolvedValue(undefined),
  removeFolderWorkspaceRunnerFiles: vi.fn()
}))

vi.mock('../../../workspace-hooks/archive-hook-config-lookup', () => ({
  hasEffectiveArchiveScriptAsync: vi.fn().mockResolvedValue(false)
}))

vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', () => ({
  blockedWslDistroForPath: vi.fn().mockResolvedValue(false)
}))

vi.mock('../../../wsl/host-lifecycle/wsl-bridge-offline', () => ({
  assertWslBridgePathOnline: vi.fn()
}))

vi.mock('./folder-workspace-pty-teardown', () => ({
  teardownFolderWorkspacePtys: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('../task-folder/project-worktree-companion-cleanup', () => ({
  assertCompanionMembersCleanForRemoval: vi.fn().mockResolvedValue(undefined),
  cleanupCompanionMembersForWorktree: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('../../../workspaces/execution-host/project-runtime-git-options', () => ({
  getLocalProjectWorktreeGitOptions: vi.fn().mockReturnValue({ wslDistro: undefined })
}))

import {
  removeOrphanOrFolderWorktree,
  type WorkspaceRegistrationRemovalRuntime
} from './workspace-registration-removal'

const FOLDER_REPO: Repo = {
  id: 'repo-folder',
  path: '/work/notes',
  displayName: 'notes',
  badgeColor: '',
  addedAt: 0,
  kind: 'folder'
}

function makeStore(
  repos: Repo[],
  metaById: Record<string, Partial<WorktreeMeta>> = {}
): RuntimeStore {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only exercise repo and worktree-meta reads.
  return {
    getRepos: () => repos,
    getWorktreeMeta: (id: string) => metaById[id],
    getWorktreeMetaForHost: (id: string) => metaById[id],
    getAllWorktreeMeta: () => metaById,
    getAllWorktreeMetaForHost: () => metaById,
    setWorktreeMeta: vi.fn()
  } as unknown as RuntimeStore
}

function makeRuntime(
  rekeyRemovedFolderWorkspace = vi.fn().mockResolvedValue({ incomplete: false })
) {
  const gateFinish = vi.fn().mockResolvedValue(undefined)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests stub only the removal runtime ports exercised by removeOrphanOrFolderWorktree.
  const runtime = {
    getLocalProvider: vi.fn().mockReturnValue(null),
    onPtyStopped: undefined,
    acquireFileWatcherRemoval: vi.fn().mockResolvedValue({ finish: gateFinish }),
    clearOptimisticReconcileToken: vi.fn(),
    removeWorktreeMetadataAndHistory: vi.fn().mockResolvedValue(undefined),
    preservedBranchCleanup: { delete: vi.fn() },
    invalidateResolvedWorktreeCache: vi.fn(),
    invalidateWorktreeScanCacheForRepo: vi.fn(),
    notifyWorktreesChanged: vi.fn(),
    workspaceChatRecords: {
      rekeyRemovedFolderWorkspace
    }
  } as unknown as WorkspaceRegistrationRemovalRuntime
  return { runtime, rekeyRemovedFolderWorkspace }
}

describe('removeOrphanOrFolderWorktree', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('rekeys saved chats of a removed plain extra folder workspace to the folder project root workspace', async () => {
    const extraId = 'repo-folder::/work/notes::workspace:extra-1'
    const rootId = 'repo-folder::/work/notes'
    const store = makeStore([FOLDER_REPO], {
      [extraId]: { instanceId: 'extra-1', displayName: 'Extra' }
    })
    const { runtime, rekeyRemovedFolderWorkspace } = makeRuntime()
    const target: RuntimeWorktreeRemovalTarget = {
      id: extraId,
      repoId: FOLDER_REPO.id,
      path: FOLDER_REPO.path,
      isMainWorktree: false
    }

    await removeOrphanOrFolderWorktree({
      runtime,
      store,
      removalTarget: target,
      cleanupHostId: 'local',
      removalHostId: 'local',
      repo: FOLDER_REPO,
      archive: { runHooks: false, allowFailedArchiveHook: false }
    })

    expect(rekeyRemovedFolderWorkspace).toHaveBeenCalledTimes(1)
    expect(rekeyRemovedFolderWorkspace).toHaveBeenCalledWith(extraId, {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: rootId,
      workspaceKind: 'git-worktree'
    })
  })

  it('does not rekey saved chats onto the project root when removing a Task Folder workspace', async () => {
    const taskFolderId = 'repo-folder::/work/notes::workspace:task-1'
    const store = makeStore([FOLDER_REPO], {
      [taskFolderId]: {
        instanceId: 'task-1',
        taskFolderId: 'tf-1',
        taskFolderRoot: '/work/task-folders/tf-1'
      }
    })
    const { runtime, rekeyRemovedFolderWorkspace } = makeRuntime()
    const target: RuntimeWorktreeRemovalTarget = {
      id: taskFolderId,
      repoId: FOLDER_REPO.id,
      path: '/work/task-folders/tf-1',
      isMainWorktree: false
    }

    await removeOrphanOrFolderWorktree({
      runtime,
      store,
      removalTarget: target,
      cleanupHostId: 'local',
      removalHostId: 'local',
      repo: FOLDER_REPO,
      archive: { runHooks: false, allowFailedArchiveHook: false }
    })

    expect(rekeyRemovedFolderWorkspace).not.toHaveBeenCalled()
  })

  it('does not rekey local saved chats when removing an SSH folder workspace', async () => {
    const sshRepo: Repo = { ...FOLDER_REPO, connectionId: 'ssh-box' }
    const extraId = 'repo-folder::/work/notes::workspace:ssh-extra-1'
    const store = makeStore([sshRepo], { [extraId]: { instanceId: 'ssh-extra-1' } })
    const { runtime, rekeyRemovedFolderWorkspace } = makeRuntime()
    const target: RuntimeWorktreeRemovalTarget = {
      id: extraId,
      repoId: sshRepo.id,
      path: sshRepo.path,
      isMainWorktree: false
    }

    await removeOrphanOrFolderWorktree({
      runtime,
      store,
      removalTarget: target,
      cleanupHostId: 'ssh:ssh-box',
      removalHostId: 'ssh:ssh-box',
      repo: sshRepo,
      archive: { runHooks: false, allowFailedArchiveHook: false }
    })

    expect(rekeyRemovedFolderWorkspace).not.toHaveBeenCalled()
  })

  it('does not rekey saved chats if the folder project was concurrently removed before rekeying', async () => {
    const extraId = 'repo-folder::/work/notes::workspace:extra-2'
    const repos: Repo[] = [FOLDER_REPO]
    const store = makeStore(repos, { [extraId]: { instanceId: 'extra-2' } })
    const { runtime, rekeyRemovedFolderWorkspace } = makeRuntime()
    vi.mocked(runtime.removeWorktreeMetadataAndHistory).mockImplementation(async () => {
      repos.length = 0
    })
    const target: RuntimeWorktreeRemovalTarget = {
      id: extraId,
      repoId: FOLDER_REPO.id,
      path: FOLDER_REPO.path,
      isMainWorktree: false
    }

    await removeOrphanOrFolderWorktree({
      runtime,
      store,
      removalTarget: target,
      cleanupHostId: 'local',
      removalHostId: 'local',
      repo: FOLDER_REPO,
      archive: { runHooks: false, allowFailedArchiveHook: false }
    })

    expect(rekeyRemovedFolderWorkspace).not.toHaveBeenCalled()
  })
})
