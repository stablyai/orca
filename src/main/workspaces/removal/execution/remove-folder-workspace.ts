import { assertWslBridgePathOnline } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import type { Repo } from '#shared/repository/repo-types'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import { killAllProcessesForWorktree } from '../../../runtime/workspaces/removal/lazy-worktree-teardown'
import { withWorktreeRemoveStageSpan } from '../../../observability/instrumentation'
import { preservedBranchCleanupScopeKey } from '#shared/git/branches/preserved-branch-cleanup'
import { notifyWorktreesChanged } from '../../catalog/worktree-change-notifications'
import { clearProviderPtyState } from '../../../ipc/pty/provider/state-cleanup'
import { getLocalPtyProvider } from '../../../providers/pty/registry'
import type { RemoveWorktreeArgs, WorktreeRemovalContext } from './worktree-removal-request'
import { getFolderWorkspaceRootId } from '../../catalog/folder-workspace-model'
import { preservedBranchCleanupByScope } from './preserved-branch-cleanup'
import { cancelLocalNaming } from '../../../text-generation/execution/source-control-generation-lanes'
import { removeWorktreeMetadataAndTransientState } from './worktree-removal-ownership'
import { teardownStops } from '../../../runtime/workspaces/removal/owned-session-teardown-policy'
import {
  gateFolderWorkspaceRemovalOnArchiveHook,
  removeFolderWorkspaceRunnerFiles
} from '../folder-workspace-archive-hook'
import {
  hostWorktreeTargetForRepo,
  readWorktreeMetaForRepo
} from '../../../persistence/host-qualified-worktree-meta'
import { getLocalProjectWorktreeGitOptions } from '../../execution-host/project-runtime-git-options'
import { hasEffectiveArchiveScriptAsync } from '../../../workspace-hooks/archive-hook-config-lookup'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { shouldDeleteWorkspaceBranch } from '../should-delete-workspace-branch'
import {
  assertCompanionMembersCleanForRemoval,
  cleanupCompanionMembersForWorktree,
  ensureCompanionsDeletable
} from '../../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import { pinRemovedFolderTaskChatLaunchDirectories } from '../../../runtime/agent-session/launch/agent-session-launch-directory'

export async function removeFolderWorkspace(
  context: WorktreeRemovalContext,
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
  if (existingMeta?.taskFolderRoot) {
    // A Task Folder rooted in an offline distro is read below even when forced.
    assertWslBridgePathOnline(existingMeta.taskFolderRoot)
  }
  if (existingMeta?.taskFolderRoot && existingMeta.taskFolderMembers) {
    await assertCompanionMembersCleanForRemoval({
      taskFolderRoot: existingMeta.taskFolderRoot,
      members: existingMeta.taskFolderMembers,
      anchorCheckoutPath: '',
      worktreeId: args.worktreeId,
      discardSubmoduleWork: args.allowUnverifiedPtyStop,
      force: args.force
    })
  }
  // Archive failure must refuse before watcher, PTY or metadata teardown (#19334).
  const archiveHookOverride = await gateFolderWorkspaceRemovalOnArchiveHook({
    store,
    repo,
    worktreeId: args.worktreeId,
    displayName: existingMeta?.displayName ?? repo.displayName,
    ...(existingMeta?.taskFolderRoot ? { workspacePath: existingMeta.taskFolderRoot } : {}),
    runArchive: !args.skipArchive,
    approvedArchiveHash: args.approvedArchiveHash,
    allowFailure: args.allowFailedArchiveHook === true,
    runtimeTarget: () => getLocalProjectWorktreeGitOptions(store, repo)
  })
  await ensureCompanionsDeletable(existingMeta)
  // When skipped, check for a configured archive script without starting a stopped WSL distro.
  const archiveSkipped =
    args.skipArchive === true &&
    isRepoOnCatalogHost(repo) &&
    (await hasEffectiveArchiveScriptAsync(repo, undefined, {
      canReadFilesystem: async () => !(await blockedWslDistroForPath(repo.path))
    }))
  const ownerHost = parseExecutionHostId(removalHostId)
  const gate = await runtime.parts.commands.acquireFileWatcherRemoval(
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
      cancelLocalNaming(existingMeta.taskFolderRoot)
      await cleanupCompanionMembersForWorktree({
        taskFolderRoot: existingMeta.taskFolderRoot,
        members: existingMeta.taskFolderMembers,
        anchorCheckoutPath: '',
        worktreeId: args.worktreeId,
        discardSubmoduleWork: args.allowUnverifiedPtyStop,
        force: args.force,
        deleteBranch: shouldDeleteWorkspaceBranch(existingMeta),
        onRemainingMembers: (taskFolderMembers) => {
          store.setWorktreeMeta(hostWorktreeTargetForRepo(args.worktreeId, repo), {
            taskFolderMembers
          })
        }
      })
    }
    if (removalHostId === LOCAL_EXECUTION_HOST_ID && existingMeta?.taskFolderRoot) {
      await pinRemovedFolderTaskChatLaunchDirectories(args.worktreeId, existingMeta.taskFolderRoot)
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
