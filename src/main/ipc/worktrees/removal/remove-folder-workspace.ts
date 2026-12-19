import type { Repo } from '../../../../shared/repository/repo-types'
import {
  isRemoteExecutionHostId,
  isRepoOnCatalogHost,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { killAllProcessesForWorktree } from '../../../runtime/workspaces/removal/lazy-worktree-teardown'
import { withWorktreeRemoveStageSpan } from '../../../observability/instrumentation'
import { preservedBranchCleanupScopeKey } from '../../../../shared/git/branches/preserved-branch-cleanup'
import { notifyWorktreesChanged } from '../worktree-change-notifications'
import { clearProviderPtyState } from '../../pty/provider/state-cleanup'
import { getLocalPtyProvider } from '../../pty/provider/registry'
import type { RemoveWorktreeArgs } from '../ipc-context-schemas'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { getFolderWorkspaceRootId } from '../folder-workspace-model'
import { preservedBranchCleanupByScope } from './preserved-branch-cleanup'
import { removeWorktreeMetadataAndTransientState } from './worktree-removal-ownership'
import { assertNoWorktreeResidentProcesses } from '../../../workspaces/removal/worktree-resident-processes'
import { removedCheckoutPaths } from '../../../runtime/workspaces/task-folder/removed-checkout-paths'
import { teardownStops } from '../../../runtime/workspaces/removal/owned-session-teardown-policy'
import {
  gateFolderWorkspaceRemovalOnArchiveHook,
  removeFolderWorkspaceRunnerFiles
} from '../../../workspaces/removal/folder-workspace-archive-hook'
import {
  hostWorktreeTargetForRepo,
  readWorktreeMetaForRepo
} from '../../../persistence/host-qualified-worktree-meta'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { hasEffectiveArchiveScriptAsync } from '../../../workspace-hooks/archive-hook-config-lookup'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  assertCompanionMembersCleanForRemoval,
  cleanupCompanionMembersForWorktree
} from '../../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'

export async function removeFolderWorkspace(
  context: WorktreeIpcContext,
  args: RemoveWorktreeArgs,
  repo: Repo,
  repoId: string,
  removalHostId: ExecutionHostId
): Promise<RemoveWorktreeResult> {
  const { mainWindow, store, runtime } = context
  if (args.worktreeId === getFolderWorkspaceRootId(repo)) {
    throw new Error('Cannot delete the project root workspace. Remove the folder project instead.')
  }
  const existingMeta =
    readWorktreeMetaForRepo(store, args.worktreeId, repo) ?? store.getWorktreeMeta(args.worktreeId)
  // The folder itself stays; its Git companions are deleted after the archive hook and PTY teardown.
  const companions =
    existingMeta?.taskFolderRoot && !isRemoteExecutionHostId(removalHostId)
      ? removedCheckoutPaths('', existingMeta.taskFolderMembers)
      : []
  if (existingMeta?.taskFolderRoot && existingMeta.taskFolderMembers) {
    await assertCompanionMembersCleanForRemoval({
      members: existingMeta.taskFolderMembers,
      anchorCheckoutPath: '',
      force: args.force
    })
    await assertNoWorktreeResidentProcesses(companions, args, 'local')
  }
  // Archive failure must refuse before watcher, PTY or metadata teardown (#19334).
  const archiveHookOverride = await gateFolderWorkspaceRemovalOnArchiveHook({
    store,
    repo,
    worktreeId: args.worktreeId,
    displayName: existingMeta?.displayName ?? repo.displayName,
    ...(existingMeta?.taskFolderRoot ? { workspacePath: existingMeta.taskFolderRoot } : {}),
    runArchive: !args.skipArchive,
    allowFailure: args.allowFailedArchiveHook === true,
    runtimeTarget: () => getLocalProjectWorktreeGitOptions(store, repo)
  })
  // When skipped, check for a configured archive script without starting a stopped WSL distro.
  const archiveSkipped =
    args.skipArchive === true &&
    isRepoOnCatalogHost(repo) &&
    (await hasEffectiveArchiveScriptAsync(repo, undefined, {
      canReadFilesystem: async () => !(await blockedWslDistroForPath(repo.path))
    }))
  // The hook can leave a process in a companion, so check again before any teardown.
  await assertNoWorktreeResidentProcesses(companions, args, 'local')
  const ownerHost = parseExecutionHostId(removalHostId)
  const gate = await runtime.acquireFileWatcherRemoval(
    repo.path,
    ownerHost?.kind === 'ssh' ? ownerHost.targetId : undefined
  )
  try {
    // Shared-root folder removal has no Git step to close shells; stop them before dropping metadata.
    await withWorktreeRemoveStageSpan('pty_sweep', 'folder', async () => {
      // Fence by resolved repo ownership; same-ID metadata can describe another host's workspace.
      const externalHost = ownerHost?.kind === 'ssh' || ownerHost?.kind === 'runtime'
      await killAllProcessesForWorktree(args.worktreeId, {
        runtime,
        resolvedWorktreeId: args.worktreeId,
        ...(ownerHost?.kind === 'ssh' ? { resolvedConnectionId: ownerHost.targetId } : {}),
        ...(ownerHost?.kind === 'runtime'
          ? { resolvedRuntimeEnvironmentId: ownerHost.environmentId }
          : {}),
        localProvider: getLocalPtyProvider(),
        onPtyStopped: clearProviderPtyState,
        // PTY inventories cannot see structured sessions; close them before forgetting the workspace.
        closeStructuredSessions: teardownStops('folder-removal', 'structured-chat'),
        ...(externalHost ? { includeProviderInventory: false, includeLocalRegistry: false } : {})
      }).catch((err) => {
        console.warn(`[worktree-teardown] failed for ${args.worktreeId}:`, err)
      })
    })
    if (existingMeta?.taskFolderRoot && existingMeta.taskFolderMembers) {
      await cleanupCompanionMembersForWorktree({
        taskFolderRoot: existingMeta.taskFolderRoot,
        members: existingMeta.taskFolderMembers,
        anchorCheckoutPath: '',
        force: args.force,
        deleteBranch: existingMeta.preserveBranchOnDelete !== true,
        onRemainingMembers: (taskFolderMembers) => {
          store.setWorktreeMeta(hostWorktreeTargetForRepo(args.worktreeId, repo), {
            taskFolderMembers
          })
        }
      })
    }
    await withWorktreeRemoveStageSpan('metadata_purge', 'folder', async () => {
      removeWorktreeMetadataAndTransientState(
        { store, runtime, entryPoint: 'folder-removal' },
        args.worktreeId,
        removalHostId,
        args.snapshotPruneBatchId
      )
    })
    preservedBranchCleanupByScope.delete(
      preservedBranchCleanupScopeKey({ worktreeId: args.worktreeId, hostId: removalHostId })
    )
    removeFolderWorkspaceRunnerFiles(repo, args.worktreeId)
    notifyWorktreesChanged(mainWindow, repoId)
    return {
      ...(archiveHookOverride ? { archiveHookOverride } : {}),
      ...(archiveSkipped ? { archiveHookSkipped: { reason: 'skipped' as const } } : {})
    }
  } finally {
    await gate.finish(false)
  }
}
