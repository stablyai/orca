import { assertWslBridgePathOnline } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import { assertWorktreeRemovalOnline } from '../../../workspaces/removal/local-worktree-removal-admission'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeWorktreeRemovalTarget } from '../catalog/runtime-worktree-selection'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorktreeTeardownRuntime } from './worktree-teardown'
import { splitWorktreeId, splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import {
  getRepoExecutionHostId,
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
import { invalidateAuthorizedRootsCache } from '../../../workspaces/authorized-roots/registered-worktree-roots-cache'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import {
  getRuntimeFolderWorkspaceRootId,
  isRuntimeFolderWorkspaceIdForRepo
} from '../catalog/runtime-folder-workspace'
import {
  commitWorkspaceSessionRekeys,
  peekActiveAgentSessionRecordStore
} from '../../session-tabs/chat/migrated-folder-workspace-rekey'
import { killAllProcessesForWorktree } from './lazy-worktree-teardown'
import { teardownFolderWorkspacePtys } from './folder-workspace-pty-teardown'
import { assertRuntimeWorktreeRemovalTargetUnchanged } from './runtime-worktree-removal-target'
import { teardownStops } from './owned-session-teardown-policy'
import type { BeforeCallerStop } from './reply-before-caller-stop'

export type WorkspaceRegistrationRemovalRuntime = WorktreeTeardownRuntime &
  Pick<
    OrcaRuntimeService,
    | 'getLocalProvider'
    | 'onPtyStopped'
    | 'acquireFileWatcherRemoval'
    | 'clearOptimisticReconcileToken'
    | 'removeWorktreeMetadataAndHistory'
    | 'preservedBranchCleanup'
    | 'invalidateResolvedWorktreeCache'
    | 'invalidateWorktreeScanCacheForRepo'
    | 'notifyWorktreesChanged'
  > & {
    workspaceChatRecords?: Pick<
      OrcaRuntimeService['workspaceChatRecords'],
      'rekeyRemovedFolderWorkspace'
    >
  }

export async function removeOrphanOrFolderWorktree({
  runtime,
  store,
  removalTarget,
  cleanupHostId,
  removalHostId,
  repo,
  force = false,
  allowUnverifiedPtyStop = false,
  archive,
  beforeCallerStop
}: {
  runtime: WorkspaceRegistrationRemovalRuntime
  store: RuntimeStore
  removalTarget: RuntimeWorktreeRemovalTarget
  cleanupHostId?: ExecutionHostId
  removalHostId?: ExecutionHostId
  repo?: Repo
  force?: boolean
  allowUnverifiedPtyStop?: boolean
  /** Same opt-in as worktree removal: archive runs only when the caller asked for hooks. */
  archive: { runHooks: boolean; allowFailedArchiveHook: boolean }
  /** Replies to a caller inside the target after every refusal, just before the PTY teardown. */
  beforeCallerStop?: BeforeCallerStop
}): Promise<(RemoveWorktreeResult & { warning?: string }) | undefined> {
  if (!repo) {
    await assertRuntimeWorktreeRemovalTargetUnchanged(store, removalTarget)
    const orphanHost = parseExecutionHostId(store.getWorktreeMeta(removalTarget.id)?.hostId)
    if (cleanupHostId && orphanHost?.id !== cleanupHostId) {
      throw new Error(
        `Workspace identity for ${removalTarget.id} no longer belongs to ${cleanupHostId}. Refresh projects and try again.`
      )
    }
    const forgotten = `Project ${removalTarget.repoId} is no longer tracked, so ${removalTarget.path} was forgotten without deleting the directory or its Git worktree registration.`
    await beforeCallerStop?.({ warning: forgotten })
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
    runtime.preservedBranchCleanup.delete(
      removalTarget.id,
      cleanupHostId ?? orphanHost?.id ?? 'local'
    )
    runtime.invalidateResolvedWorktreeCache()
    runtime.invalidateWorktreeScanCacheForRepo(removalTarget.repoId)
    invalidateAuthorizedRootsCache()
    runtime.notifyWorktreesChanged(removalTarget.repoId)
    return { warning: forgotten }
  }

  if (!isFolderRepo(repo)) {
    // Every runtime git removal passes here first: forced or not, an offline workspace's files are never read, which could start its distro.
    assertWorktreeRemovalOnline(repo, removalTarget.path)
    return undefined
  }
  await assertRuntimeWorktreeRemovalTargetUnchanged(store, removalTarget)
  if (removalTarget.id === getRuntimeFolderWorkspaceRootId(repo)) {
    throw new Error('Cannot delete the project root workspace. Remove the folder project instead.')
  }
  const existingMeta =
    readWorktreeMetaForRepo(store, removalTarget.id, repo) ??
    store.getWorktreeMeta(removalTarget.id)
  if (existingMeta?.taskFolderRoot) {
    // A Task Folder rooted in an offline distro is read below even when forced.
    assertWslBridgePathOnline(existingMeta.taskFolderRoot)
  }
  if (existingMeta?.taskFolderRoot && existingMeta.taskFolderMembers) {
    await assertCompanionMembersCleanForRemoval({
      members: existingMeta.taskFolderMembers,
      anchorCheckoutPath: '',
      discardSubmoduleWork: allowUnverifiedPtyStop,
      force
    })
  }
  // Archive failure must refuse before watcher, PTY or metadata teardown (#19334).
  const archiveHookOverride = await gateFolderWorkspaceRemovalOnArchiveHook({
    store,
    repo,
    worktreeId: removalTarget.id,
    displayName: existingMeta?.displayName ?? repo.displayName,
    ...(existingMeta?.taskFolderRoot ? { workspacePath: existingMeta.taskFolderRoot } : {}),
    runArchive: archive.runHooks,
    allowFailure: archive.allowFailedArchiveHook,
    runtimeTarget: () => getLocalProjectWorktreeGitOptions(store, repo)
  })
  // Without --run-hooks, look at the folder only to warn, and never start its stopped WSL distro for that.
  const archiveSkipped =
    !archive.runHooks &&
    isRepoOnCatalogHost(repo) &&
    (await hasEffectiveArchiveScriptAsync(repo, undefined, {
      canReadFilesystem: async () => !(await blockedWslDistroForPath(repo.path))
    }))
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
    await beforeCallerStop?.(accepted)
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
        discardSubmoduleWork: allowUnverifiedPtyStop,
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
    await rekeyRemovedFolderWorkspaceChats(runtime, store, repo, removalTarget, existingMeta)
    removeFolderWorkspaceRunnerFiles(repo, removalTarget.id)
    runtime.preservedBranchCleanup.delete(removalTarget.id, cleanupHostId)
    runtime.invalidateResolvedWorktreeCache()
    runtime.notifyWorktreesChanged(repo.id)
    return accepted
  } finally {
    await gate.finish(false)
  }
}

/** Moves saved chats of a removed plain extra folder workspace to its project's root workspace so they stay reopenable. */
async function rekeyRemovedFolderWorkspaceChats(
  runtime: WorkspaceRegistrationRemovalRuntime,
  store: RuntimeStore,
  repo: Repo,
  removalTarget: RuntimeWorktreeRemovalTarget,
  existingMeta: ReturnType<RuntimeStore['getWorktreeMeta']> | undefined
): Promise<void> {
  const removedWorkspaceId = removalTarget.id
  const rootWorkspaceId = getRuntimeFolderWorkspaceRootId(repo)
  if (
    existingMeta?.taskFolderRoot ||
    existingMeta?.taskFolderId ||
    !areWorktreePathsEqual(removalTarget.path, repo.path) ||
    !isRepoOnCatalogHost(repo) ||
    !isRuntimeFolderWorkspaceIdForRepo(repo, removedWorkspaceId) ||
    removedWorkspaceId === rootWorkspaceId
  ) {
    return
  }
  const executionHostId = getRepoExecutionHostId(repo)
  if (
    !store
      .getRepos()
      .some(
        (row) =>
          row.id === repo.id &&
          isFolderRepo(row) &&
          getRepoExecutionHostId(row) === executionHostId &&
          areWorktreePathsEqual(row.path, repo.path)
      )
  ) {
    return
  }
  const targetLocation = {
    executionHostId,
    wslDistro: getLocalProjectWorktreeGitOptions(store, repo).wslDistro ?? null,
    workspaceId: rootWorkspaceId,
    workspaceKind: 'git-worktree' as const
  }
  try {
    if (runtime.workspaceChatRecords) {
      await runtime.workspaceChatRecords.rekeyRemovedFolderWorkspace(
        removedWorkspaceId,
        targetLocation
      )
      return
    }
    const chatStore = peekActiveAgentSessionRecordStore()
    if (chatStore) {
      await commitWorkspaceSessionRekeys(
        chatStore,
        [[removedWorkspaceId, rootWorkspaceId]],
        () => targetLocation
      )
    }
  } catch (error) {
    console.warn(
      `[worktree-teardown] could not move saved chats from ${removedWorkspaceId} to ${rootWorkspaceId}:`,
      error
    )
  }
}
