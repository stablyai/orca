import { isRepoOnCatalogHost } from '../../../shared/execution-host/execution-host'
import {
  holdsUnsavedTextExcept,
  type ConfirmedDraft
} from '#shared/workspace-session/confirmed-drafts'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { projectGroupHookOwner } from '../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type {
  ArchiveHookOverride,
  ArchiveHookSkipped
} from '../../../shared/worktree/removal/archive-hook-removal-gate'
import { UNSAVED_DRAFTS_REMOVAL_REFUSAL } from '../../../shared/worktree/removal/removal'
import { botHomeFolder } from '../../bots/workspaces/bot-home'
import { hasEffectiveArchiveScriptAsync } from '../../workspace-hooks/archive-hook-config-lookup'
import { gateFolderWorkspaceRemovalOnArchiveHook } from '../../workspaces/removal/folder-workspace-archive-hook'
import { noteWorkspaceRemovedInOrca } from '../../workspaces/removal/workspaces-removed-in-orca'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  assertWslMoveProjectWritable,
  isLocalWslMoveRow
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { keepsWslMovedFolderSessions } from '../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import {
  assertUniqueIdWhenRequired,
  type FolderWorkspaceMutationOptions
} from './folder-workspace-unique-id-mutation'
import { removeEmptyThreadFolder } from './thread-home'
import type { RuntimeProjectGroupDependencies } from './runtime-project-group-controller'
import type { BeforeCallerStop } from '../workspaces/removal/reply-before-caller-stop'

export type FolderWorkspaceDeleteOptions = FolderWorkspaceMutationOptions & {
  runHooks?: boolean
  approvedArchiveHash?: string
  allowFailedArchiveHook?: boolean
  /** The group being deleted with this workspace; one worker, unsaved text or WSL project move anywhere in it refuses before anything is removed. */
  deletingGroupId?: string
  /** Bot homes are torn down by the bot's own delete, which checks for unsaved drafts only before it starts. */
  discardUnsavedDrafts?: boolean
  /** The texts the user confirmed discarding; any other text still refuses. */
  confirmedDrafts?: readonly ConfirmedDraft[]
  /** No dialog here asked about unsaved text: a window that closes with this workspace hands its text over. */
  unsavedTextUnasked?: boolean
  /** Internal-only: bot and bot-group teardown may remove their own home folder workspace. */
  allowBotHome?: boolean
  /** Replies to a caller inside the target after every refusal, just before the PTY teardown. */
  beforeCallerStop?: BeforeCallerStop
}

function hasUnsavedDraft(
  store: NonNullable<ReturnType<RuntimeProjectGroupDependencies['getStore']>>,
  ownerKey: string,
  confirmed: readonly ConfirmedDraft[] = []
): boolean {
  return store
    .getWorkspaceSessionHostIds()
    .some((hostId) =>
      store
        .getWorkspaceSession(hostId)
        .openFilesByWorktree?.[ownerKey]?.some((file) => holdsUnsavedTextExcept(file, confirmed))
    )
}

/** For a bot or group delete, before it starts: refuses when a listed workspace's session holds unsaved editor text. */
export function refuseUnsavedFolderDrafts(
  store: NonNullable<ReturnType<RuntimeProjectGroupDependencies['getStore']>>,
  folderWorkspaceId: string
): void {
  const listed = store.getFolderWorkspaces().some((entry) => entry.id === folderWorkspaceId)
  if (listed && hasUnsavedDraft(store, folderWorkspaceKey(folderWorkspaceId))) {
    throw new Error(UNSAVED_DRAFTS_REMOVAL_REFUSAL)
  }
}

export async function deleteFolderWorkspaceRow(
  deps: RuntimeProjectGroupDependencies,
  folderWorkspaceId: string,
  options: FolderWorkspaceDeleteOptions
): Promise<{
  deleted: boolean
  archiveHookOverride?: ArchiveHookOverride
  archiveHookSkipped?: ArchiveHookSkipped
}> {
  const store = deps.getStore()
  if (!store) {
    throw new Error('runtime_unavailable')
  }
  assertUniqueIdWhenRequired(store, folderWorkspaceId, options)
  const workspace = store.getFolderWorkspaces().find((entry) => entry.id === folderWorkspaceId)
  if (options.requireUniqueId && !workspace) {
    return { deleted: false }
  }
  const local = workspace && isLocalWslMoveRow(workspace)
  if (workspace && !options.allowBotHome) {
    const bots = store.getBotsIncludingPending()
    if (
      bots.some(
        (bot) =>
          bot.folderWorkspaceId === folderWorkspaceId ||
          (local && bot.folderWorkspaceId === bot.id && botHomeFolder(bot) === workspace.folderPath)
      )
    ) {
      throw new Error('Cannot delete a bot home folder workspace directly. Delete the bot instead.')
    }
    if (await deps.isBotGroupHome?.(folderWorkspaceId)) {
      throw new Error(
        'Cannot delete a bot group home folder workspace directly. Delete the bot group instead.'
      )
    }
  }
  if (local) {
    assertWslMoveProjectWritable(store, { folderWorkspaceId })
  }
  // The purge drops the session's unsaved editor text, which lives nowhere else; desktop blocks first.
  // Checked again before the purge: a draft can land while the archive hook or teardown runs.
  const refuseUnsavedDrafts = (): void => {
    if (
      workspace &&
      !options.discardUnsavedDrafts &&
      hasUnsavedDraft(store, folderWorkspaceKey(folderWorkspaceId), options.confirmedDrafts)
    ) {
      throw new Error(UNSAVED_DRAFTS_REMOVAL_REFUSAL)
    }
  }
  refuseUnsavedDrafts()
  let gate:
    | Awaited<ReturnType<RuntimeProjectGroupDependencies['acquireFileWatcherRemoval']>>
    | undefined
  let cleanupState: void | Promise<void> = undefined
  let archiveHookOverride: ArchiveHookOverride | undefined
  let archiveHookSkipped: ArchiveHookSkipped | undefined
  try {
    if (workspace) {
      const worktreeId = folderWorkspaceKey(folderWorkspaceId)
      if (!options.allowBotHome) {
        deps.assertNoLiveChildWorker(worktreeId)
      }
      const group = store.getProjectGroups().find((entry) => entry.id === workspace.projectGroupId)
      const owner = group && projectGroupHookOwner(group)
      if (owner) {
        archiveHookOverride = await gateFolderWorkspaceRemovalOnArchiveHook({
          repo: owner,
          worktreeId,
          displayName: workspace.name,
          workspacePath: workspace.folderPath,
          runArchive: options.runHooks === true,
          approvedArchiveHash: options.approvedArchiveHash,
          allowFailure: options.allowFailedArchiveHook === true,
          runtimeTarget: () => undefined
        })
        if (
          options.runHooks !== true &&
          isRepoOnCatalogHost(owner) &&
          (await hasEffectiveArchiveScriptAsync(owner, undefined, {
            canReadFilesystem: async () => !(await blockedWslDistroForPath(owner.path))
          }))
        ) {
          archiveHookSkipped = { reason: 'skipped' }
        }
      }
      // Mixed-host groups have no single PTY target; skip the sweep so forgetting still succeeds.
      let connectionId: string | null | undefined
      try {
        connectionId = deps.resolveFolderConnectionId(workspace)
      } catch (error) {
        console.warn(`[folder-workspace] skipping PTY teardown for ${worktreeId}:`, error)
      }
      if (connectionId !== undefined) {
        gate = await deps.acquireFileWatcherRemoval(workspace.folderPath, connectionId ?? undefined)
        await options.beforeCallerStop?.({
          ...(archiveHookOverride ? { archiveHookOverride } : {}),
          ...(archiveHookSkipped ? { archiveHookSkipped } : {})
        })
        await deps.teardownFolderWorkspacePtys(worktreeId, connectionId)
      }
      // Twins share every record keyed by the id, so a twin added during teardown stops the delete here.
      assertUniqueIdWhenRequired(
        store,
        folderWorkspaceId,
        options,
        'Its terminals may already be stopped; nothing else was changed.'
      )
      // Its terminals could still start a worker until the teardown ended.
      if (!options.allowBotHome) {
        deps.assertNoLiveChildWorker(worktreeId)
      }
      refuseUnsavedDrafts()
      // Fired here (timing unchanged) but awaited at the end: the delete may
      // only resolve after the purge has landed. `folder:<uuid>` ids parse to
      // no filesystem path, so the pretrust drop inside the purge skips here —
      // sibling workspaces may share the path even after this row is gone.
      // A kept moved folder's tabs still need its history and metadata.
      if (!keepsWslMovedFolderSessions(workspace)) {
        cleanupState = deps.cleanupRemovedFolderWorkspaceState(worktreeId)
        if (options.unsavedTextUnasked) {
          // After the cleanup, whose own note does not say so.
          noteWorkspaceRemovedInOrca(worktreeId, workspace.executionHostId ?? undefined, {
            unsavedTextUnasked: true
          })
        }
      }
    }
    const deleted = store.removeFolderWorkspace(folderWorkspaceId)
    if (deleted) {
      deps.forgetWorktreeCreate?.(folderWorkspaceKey(folderWorkspaceId))
      deps.notifyReposChanged()
      // The same removal a worktree announces, so its consumers end work held there too.
      if (workspace) {
        deps.emitWorktreeLifecycle({
          kind: 'removed',
          worktreeId: folderWorkspaceKey(folderWorkspaceId),
          path: workspace.folderPath,
          ...(workspace.executionHostId ? { hostId: workspace.executionHostId } : {})
        })
      }
    }
    await cleanupState
    if (deleted && workspace) {
      await removeEmptyThreadFolder(store, workspace)
    }
    return {
      deleted,
      ...(archiveHookOverride ? { archiveHookOverride } : {}),
      ...(archiveHookSkipped ? { archiveHookSkipped } : {})
    }
  } finally {
    await gate?.finish(false)
  }
}
