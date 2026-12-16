import { assertWslBridgePathOnline } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import { assertWorktreeRemovalOnline } from '../../../workspaces/removal/local-worktree-removal-admission'
import { shouldDeleteWorkspaceBranch } from '../../../workspaces/removal/should-delete-workspace-branch'
import type { RuntimeHostPart } from '../../construction/runtime-host-part'
import type { RuntimeCommands } from '../../construction/runtime-commands-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeWorktreeRemovalTarget } from '../catalog/runtime-worktree-selection'
import type { WorkspaceLookups } from '../catalog/workspace-lookups-contract'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorktreeTeardownRuntime } from './worktree-teardown'
import { splitWorktreeId, splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import {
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
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { getRuntimeFolderWorkspaceRootId } from '../catalog/runtime-folder-workspace'
import { cancelLocalNaming } from '../../../text-generation/execution/source-control-generation-lanes'
import { killAllProcessesForWorktree } from './lazy-worktree-teardown'
import { teardownFolderWorkspacePtys } from './folder-workspace-pty-teardown'
import { assertRuntimeWorktreeRemovalTargetUnchanged } from './runtime-worktree-removal-target'
import { teardownStops } from './owned-session-teardown-policy'
import type { RuntimeWorkspaces } from '../runtime-workspaces-contract'
import type { WorkspaceRemoval } from './workspace-removal-contract'
import type { BeforeCallerStop } from './reply-before-caller-stop'
import { assertWorktreeRemovalProjectStillOrphaned } from '../../../workspaces/removal/worktree-removal-repo-owner'

export type WorkspaceRegistrationRemovalRuntime = WorktreeTeardownRuntime & {
  parts: {
    host: Pick<RuntimeHostPart, 'getLocalProvider' | 'onPtyStopped'>
    catalog: Pick<
      WorkspaceLookups,
      'invalidateResolvedWorktreeCache' | 'invalidateWorktreeScanCacheForRepo'
    >
    commands: Pick<RuntimeCommands, 'acquireFileWatcherRemoval'>
    events: Pick<RuntimeEvents, 'notifyWorktreesChanged'>
    workspaces: Pick<RuntimeWorkspaces, 'clearOptimisticReconcileToken'>
  }
}

/** What the runtime still keeps for a workspace whose checkout is gone or was never Git's. */
export type WorkspaceRemovalRecords = Pick<
  WorkspaceRemoval,
  'preservedBranchCleanup' | 'removeWorktreeMetadataAndHistory'
>

export async function removeOrphanOrFolderWorktree({
  runtime,
  removal,
  store,
  removalTarget,
  cleanupHostId,
  removalHostId,
  approvedArchiveHash,
  repo,
  force = false,
  allowUnverifiedPtyStop = false,
  keepCompanionChanges,
  archive,
  beforeCallerStop
}: {
  runtime: WorkspaceRegistrationRemovalRuntime
  removal: WorkspaceRemovalRecords
  store: RuntimeStore
  removalTarget: RuntimeWorktreeRemovalTarget
  cleanupHostId?: ExecutionHostId
  removalHostId?: ExecutionHostId
  approvedArchiveHash: string | undefined
  repo?: Repo
  force?: boolean
  allowUnverifiedPtyStop?: boolean
  keepCompanionChanges?: boolean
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
    const selectedHostId = cleanupHostId ?? orphanHost?.id
    assertWorktreeRemovalProjectStillOrphaned(store, removalTarget.repoId, selectedHostId)
    const forgotten = `Project ${removalTarget.repoId} is no longer tracked, so ${removalTarget.path} was forgotten without deleting the directory or its Git worktree registration.`
    await beforeCallerStop?.({ warning: forgotten })
    const ptyProvider = runtime.parts.host.getLocalProvider()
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
        onPtyStopped: runtime.parts.host.onPtyStopped ?? undefined,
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
      await runtime.parts.commands
        .acquireFileWatcherRemoval(
          orphanWatcherPath,
          orphanHost?.kind === 'ssh' ? orphanHost.targetId : undefined
        )
        .then((gate) => gate.finish(false))
        .catch(() => {})
    }
    assertWorktreeRemovalProjectStillOrphaned(store, removalTarget.repoId, selectedHostId)
    runtime.parts.workspaces.clearOptimisticReconcileToken(removalTarget.id)
    await removal.removeWorktreeMetadataAndHistory(
      store,
      removalTarget.id,
      cleanupHostId ?? orphanHost?.id,
      { unsavedTextUnasked: true }
    )
    removal.preservedBranchCleanup.delete(
      removalTarget.id,
      cleanupHostId ?? orphanHost?.id ?? 'local'
    )
    runtime.parts.catalog.invalidateResolvedWorktreeCache()
    runtime.parts.catalog.invalidateWorktreeScanCacheForRepo(removalTarget.repoId)
    invalidateAuthorizedRootsCache()
    runtime.parts.events.notifyWorktreesChanged(removalTarget.repoId)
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
  const assertCompanionsClean = async (): Promise<void> => {
    if (existingMeta?.taskFolderRoot && existingMeta.taskFolderMembers) {
      await assertCompanionMembersCleanForRemoval({
        taskFolderRoot: existingMeta.taskFolderRoot,
        members: existingMeta.taskFolderMembers,
        anchorCheckoutPath: '',
        worktreeId: removalTarget.id,
        discardSubmoduleWork: allowUnverifiedPtyStop,
        force,
        checkForcedChanges: keepCompanionChanges
      })
    }
  }
  await assertCompanionsClean()
  // Archive failure must refuse before watcher, PTY or metadata teardown (#19334).
  const archiveHookOverride = await gateFolderWorkspaceRemovalOnArchiveHook({
    store,
    repo,
    worktreeId: removalTarget.id,
    displayName: existingMeta?.displayName ?? repo.displayName,
    ...(existingMeta?.taskFolderRoot ? { workspacePath: existingMeta.taskFolderRoot } : {}),
    runArchive: archive.runHooks,
    approvedArchiveHash,
    allowFailure: archive.allowFailedArchiveHook,
    // The archive script could have written since the check above; nothing is stopped yet.
    ...(keepCompanionChanges ? { afterArchive: assertCompanionsClean } : {}),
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
  const gate = await runtime.parts.commands.acquireFileWatcherRemoval(
    repo.path,
    folderConnectionId ?? undefined
  )
  try {
    await beforeCallerStop?.(accepted)
    await teardownFolderWorkspacePtys(
      {
        runtime,
        getLocalProvider: () => runtime.parts.host.getLocalProvider(),
        onPtyStopped: runtime.parts.host.onPtyStopped
      },
      removalTarget.id,
      folderConnectionId
    )
    if (existingMeta?.taskFolderRoot && existingMeta.taskFolderMembers) {
      cancelLocalNaming(existingMeta.taskFolderRoot)
      await cleanupCompanionMembersForWorktree({
        taskFolderRoot: existingMeta.taskFolderRoot,
        members: existingMeta.taskFolderMembers,
        anchorCheckoutPath: '',
        worktreeId: removalTarget.id,
        discardSubmoduleWork: allowUnverifiedPtyStop,
        keepCompanionChanges,
        force,
        deleteBranch: shouldDeleteWorkspaceBranch(existingMeta),
        onRemainingMembers: (taskFolderMembers) => {
          store.setWorktreeMeta(hostWorktreeTargetForRepo(removalTarget.id, repo), {
            taskFolderMembers
          })
        }
      })
    }
    await removal.removeWorktreeMetadataAndHistory(store, removalTarget.id, removalHostId, {
      unsavedTextUnasked: true
    })
    removeFolderWorkspaceRunnerFiles(repo, removalTarget.id)
    removal.preservedBranchCleanup.delete(removalTarget.id, cleanupHostId)
    runtime.parts.catalog.invalidateResolvedWorktreeCache()
    runtime.parts.events.notifyWorktreesChanged(repo.id)
    return accepted
  } finally {
    await gate.finish(false)
  }
}
