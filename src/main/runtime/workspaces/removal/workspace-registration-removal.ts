import type { OrcaRuntimeWithRemoveManagedWorktree } from './workspace-removal'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeWorktreeRemovalTarget } from '../catalog/runtime-worktree-selection'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorktreeTeardownRuntime } from './worktree-teardown'
import { splitWorktreeId, splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import {
  isRemoteExecutionHostId,
  isRepoOnCatalogHost,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import {
  hostWorktreeTargetForRepo,
  readWorktreeMetaForRepo
} from '../../../persistence/host-qualified-worktree-meta'
import { hasEffectiveArchiveScriptAsync } from '../../../workspace-hooks/archive-hook-config-lookup'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  gateFolderWorkspaceRemovalOnArchiveHook,
  removeFolderWorkspaceRunnerFiles
} from '../../../workspaces/removal/folder-workspace-archive-hook'
import {
  assertCompanionMembersCleanForRemoval,
  cleanupCompanionMembersForWorktree
} from '../task-folder/project-worktree-companion-cleanup'
import { invalidateAuthorizedRootsCache } from '../../../ipc/worktrees/removal/registered-worktree-roots-cache'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { getRuntimeFolderWorkspaceRootId } from '../catalog/runtime-folder-workspace'
import { killAllProcessesForWorktree } from './lazy-worktree-teardown'
import {
  assertNoWorktreeResidentProcesses,
  type WorkspaceProcessesPolicy
} from '../../../workspaces/removal/worktree-resident-processes'
import { removedCheckoutPaths } from '../task-folder/removed-checkout-paths'
import { teardownFolderWorkspacePtys } from './folder-workspace-pty-teardown'
import { assertRuntimeWorktreeRemovalTargetUnchanged } from './runtime-worktree-removal-target'
import { teardownStops } from './owned-session-teardown-policy'
import type { BeforeCallerStop } from './reply-before-caller-stop'

type WorkspaceRegistrationRemovalRuntime = WorktreeTeardownRuntime &
  Pick<
    OrcaRuntimeWithRemoveManagedWorktree,
    | 'getLocalProvider'
    | 'onPtyStopped'
    | 'acquireFileWatcherRemoval'
    | 'clearOptimisticReconcileToken'
    | 'removeWorktreeMetadataAndHistory'
    | 'preservedBranchCleanup'
    | 'invalidateResolvedWorktreeCache'
    | 'invalidateWorktreeScanCacheForRepo'
    | 'notifyWorktreesChanged'
  >

export async function removeOrphanOrFolderWorktree({
  runtime,
  store,
  removalTarget,
  cleanupHostId,
  removalHostId,
  repo,
  requested
}: {
  runtime: WorkspaceRegistrationRemovalRuntime
  store: RuntimeStore
  removalTarget: RuntimeWorktreeRemovalTarget
  cleanupHostId?: ExecutionHostId
  removalHostId?: ExecutionHostId
  repo?: Repo
  /** Same opt-ins as worktree removal: archive runs only when the caller asked for hooks, and so does the process check. */
  requested: {
    force?: boolean
    runHooks: boolean
    allowFailedArchiveHook: boolean
    /** Replies to a caller inside the target after every refusal, just before the PTY teardown. */
    beforeCallerStop?: BeforeCallerStop
  } & WorkspaceProcessesPolicy
}): Promise<(RemoveWorktreeResult & { warning?: string }) | undefined> {
  const force = requested.force === true
  if (!repo) {
    await assertRuntimeWorktreeRemovalTargetUnchanged(store, removalTarget)
    const orphanHost = parseExecutionHostId(store.getWorktreeMeta(removalTarget.id)?.hostId)
    if (cleanupHostId && orphanHost?.id !== cleanupHostId) {
      throw new Error(
        `Workspace identity for ${removalTarget.id} no longer belongs to ${cleanupHostId}. Refresh projects and try again.`
      )
    }
    const forgotten = `Project ${removalTarget.repoId} is no longer tracked, so ${removalTarget.path} was forgotten without deleting the directory or its Git worktree registration.`
    await requested.beforeCallerStop?.({ warning: forgotten })
    const ptyProvider = runtime.getLocalProvider()
    const externalOrphanHost = orphanHost?.kind === 'ssh' || orphanHost?.kind === 'runtime'
    if (ptyProvider) {
      await killAllProcessesForWorktree(removalTarget.id, {
        runtime,
        resolvedWorktreeId: removalTarget.id,
        ...(orphanHost?.kind === 'ssh' ? { resolvedConnectionId: orphanHost.targetId } : {}),
        ...(orphanHost?.kind === 'runtime'
          ? { resolvedRuntimeEnvironmentId: orphanHost.environmentId }
          : {}),
        localProvider: ptyProvider,
        onPtyStopped: runtime.onPtyStopped ?? undefined,
        // PTY sweeps miss structured chats; close them best-effort before forgetting the workspace.
        closeStructuredSessions: teardownStops('worktree-removal', 'structured-chat'),
        ...(externalOrphanHost
          ? { includeProviderInventory: false, includeLocalRegistry: false }
          : {})
      }).catch((error) => {
        console.warn(`[worktree-teardown] orphan cleanup failed for ${removalTarget.id}:`, error)
      })
    }
    const orphanFullPath = splitWorktreeId(removalTarget.id)?.worktreePath
    const orphanWatcherPath =
      splitWorktreeIdForFilesystem(removalTarget.id)?.worktreePath === orphanFullPath
        ? orphanFullPath
        : undefined
    if (orphanWatcherPath) {
      await runtime
        .acquireFileWatcherRemoval(
          orphanWatcherPath,
          orphanHost?.kind === 'ssh' ? orphanHost.targetId : undefined
        )
        .then((gate) => gate.finish(false))
        .catch(() => {})
    }
    runtime.clearOptimisticReconcileToken(removalTarget.id)
    await runtime.removeWorktreeMetadataAndHistory(
      store,
      removalTarget.id,
      cleanupHostId ?? orphanHost?.id
    )
    runtime.preservedBranchCleanup.delete(removalTarget.id, cleanupHostId)
    runtime.invalidateResolvedWorktreeCache()
    runtime.invalidateWorktreeScanCacheForRepo(removalTarget.repoId)
    invalidateAuthorizedRootsCache()
    runtime.notifyWorktreesChanged(removalTarget.repoId)
    return { warning: forgotten }
  }

  if (!isFolderRepo(repo)) {
    return undefined
  }
  await assertRuntimeWorktreeRemovalTargetUnchanged(store, removalTarget)
  if (removalTarget.id === getRuntimeFolderWorkspaceRootId(repo)) {
    throw new Error('Cannot delete the project root workspace. Remove the folder project instead.')
  }
  const existingMeta =
    readWorktreeMetaForRepo(store, removalTarget.id, repo) ??
    store.getWorktreeMeta(removalTarget.id)
  // The folder itself stays; its Git companions are deleted after the archive hook and PTY teardown.
  const companions =
    existingMeta?.taskFolderRoot && !isRemoteExecutionHostId(removalHostId)
      ? removedCheckoutPaths('', existingMeta.taskFolderMembers)
      : []
  if (existingMeta?.taskFolderRoot && existingMeta.taskFolderMembers) {
    await assertCompanionMembersCleanForRemoval({
      members: existingMeta.taskFolderMembers,
      anchorCheckoutPath: '',
      force
    })
    await assertNoWorktreeResidentProcesses(companions, requested, 'remote')
  }
  // Archive failure must refuse before watcher, PTY or metadata teardown (#19334).
  const archiveHookOverride = await gateFolderWorkspaceRemovalOnArchiveHook({
    store,
    repo,
    worktreeId: removalTarget.id,
    displayName: existingMeta?.displayName ?? repo.displayName,
    ...(existingMeta?.taskFolderRoot ? { workspacePath: existingMeta.taskFolderRoot } : {}),
    runArchive: requested.runHooks,
    allowFailure: requested.allowFailedArchiveHook,
    runtimeTarget: () => getLocalProjectWorktreeGitOptions(store, repo)
  })
  // Without --run-hooks, look at the folder only to warn, and never start its stopped WSL distro for that.
  const archiveSkipped =
    !requested.runHooks &&
    isRepoOnCatalogHost(repo) &&
    (await hasEffectiveArchiveScriptAsync(repo, undefined, {
      canReadFilesystem: async () => !(await blockedWslDistroForPath(repo.path))
    }))
  // The hook can leave a process in a companion, so check again before any teardown.
  await assertNoWorktreeResidentProcesses(companions, requested, 'remote')
  // Use the resolved SSH owner, including executionHostId-only rows; runtime-nested targets belong to that environment's namespace.
  const folderHost = parseExecutionHostId(removalHostId)
  const folderConnectionId = folderHost?.kind === 'ssh' ? folderHost.targetId : null
  const accepted = {
    ...(archiveHookOverride ? { archiveHookOverride } : {}),
    ...(archiveSkipped
      ? {
          archiveHookSkipped: { reason: 'skipped' as const },
          warning:
            'orca.yaml archive hook skipped for this folder workspace; pass --run-hooks to run it.'
        }
      : {})
  }
  const gate = await runtime.acquireFileWatcherRemoval(repo.path, folderConnectionId ?? undefined)
  try {
    await requested.beforeCallerStop?.(accepted)
    await teardownFolderWorkspacePtys(
      {
        runtime,
        getLocalProvider: () => runtime.getLocalProvider(),
        onPtyStopped: runtime.onPtyStopped
      },
      removalTarget.id,
      folderConnectionId
    )
    if (existingMeta?.taskFolderRoot && existingMeta.taskFolderMembers) {
      await cleanupCompanionMembersForWorktree({
        taskFolderRoot: existingMeta.taskFolderRoot,
        members: existingMeta.taskFolderMembers,
        anchorCheckoutPath: '',
        force,
        deleteBranch: existingMeta.preserveBranchOnDelete !== true,
        onRemainingMembers: (taskFolderMembers) => {
          store.setWorktreeMeta(hostWorktreeTargetForRepo(removalTarget.id, repo), {
            taskFolderMembers
          })
        }
      })
    }
    await runtime.removeWorktreeMetadataAndHistory(store, removalTarget.id, removalHostId)
    removeFolderWorkspaceRunnerFiles(repo, removalTarget.id)
    runtime.preservedBranchCleanup.delete(removalTarget.id, cleanupHostId)
    runtime.invalidateResolvedWorktreeCache()
    runtime.notifyWorktreesChanged(repo.id)
    return accepted
  } finally {
    await gate.finish(false)
  }
}
