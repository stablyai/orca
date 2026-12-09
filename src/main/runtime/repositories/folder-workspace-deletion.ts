import { isAiVaultAgent } from '../../../shared/ai-vault/contracts/ai-vault-types'
import {
  getConnectionExecutionHostId,
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import {
  normalizeCapturedDeletedWorkspaceSessions,
  type CapturedDeletedWorkspaceSession
} from '../../../shared/workspace-cleanup/deleted-workspace-folder-tombstone'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { projectGroupHookOwner } from '../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type {
  ArchiveHookOverride,
  ArchiveHookSkipped
} from '../../../shared/worktree/removal/archive-hook-removal-gate'
import { UNSAVED_DRAFTS_REMOVAL_REFUSAL } from '../../../shared/worktree/removal/removal'
import { botHomeFolder } from '../../bots/bot-home'
import { hasEffectiveArchiveScriptAsync } from '../../workspace-hooks/archive-hook-config-lookup'
import { gateFolderWorkspaceRemovalOnArchiveHook } from '../../workspaces/removal/folder-workspace-archive-hook'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  assertWslMoveProjectWritable,
  isLocalWslMoveRow
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import {
  assertUniqueIdWhenRequired,
  type FolderWorkspaceMutationOptions
} from './folder-workspace-unique-id-mutation'
import type { RuntimeProjectGroupDependencies } from './runtime-project-group-controller'

export type FolderWorkspaceDeleteOptions = FolderWorkspaceMutationOptions & {
  runHooks?: boolean
  allowFailedArchiveHook?: boolean
  /** Bot homes are torn down by the bot's own delete, which checks for unsaved drafts only before it starts. */
  discardUnsavedDrafts?: boolean
  /** Internal-only: bot and bot-group teardown may remove their own home folder workspace. */
  allowBotHome?: boolean
  assertNoLiveChildWorker?: (targetId: string) => void
}

function hasUnsavedDraft(
  store: NonNullable<ReturnType<RuntimeProjectGroupDependencies['getStore']>>,
  ownerKey: string
): boolean {
  return (store.getWorkspaceSessionHostIds?.() ?? []).some((hostId) =>
    store
      .getWorkspaceSession?.(hostId)
      ?.openFilesByWorktree?.[ownerKey]?.some((file) => file.dirtyDraftContent !== undefined)
  )
}

/** For the bot delete, before it starts: refuses when its listed home's session holds unsaved editor text. */
export function refuseUnsavedFolderDrafts(
  store: NonNullable<ReturnType<RuntimeProjectGroupDependencies['getStore']>>,
  folderWorkspaceId: string
): void {
  const listed = store.getFolderWorkspaces?.().some((entry) => entry.id === folderWorkspaceId)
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
  if (!store?.removeFolderWorkspace) {
    throw new Error('runtime_unavailable')
  }
  assertUniqueIdWhenRequired(store, folderWorkspaceId, options)
  const workspace = store.getFolderWorkspaces?.().find((entry) => entry.id === folderWorkspaceId)
  if (options.requireUniqueId && !workspace) {
    return { deleted: false }
  }
  const local = workspace && isLocalWslMoveRow(workspace)
  if (workspace && !options.allowBotHome) {
    const bots = store.getBotsIncludingPending?.() ?? store.getBots?.()
    if (
      bots?.some(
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
      hasUnsavedDraft(store, folderWorkspaceKey(folderWorkspaceId))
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
  let resolvedHostId: ExecutionHostId | undefined
  let capturedSessions: CapturedDeletedWorkspaceSession[] | undefined
  try {
    if (workspace) {
      const worktreeId = folderWorkspaceKey(folderWorkspaceId)
      if (!options.allowBotHome) {
        options.assertNoLiveChildWorker?.(worktreeId)
      }
      const group = store
        .getProjectGroups?.()
        .find((entry) => entry.id === workspace.projectGroupId)
      const owner = group && projectGroupHookOwner(group)
      if (owner) {
        archiveHookOverride = await gateFolderWorkspaceRemovalOnArchiveHook({
          repo: owner,
          worktreeId,
          displayName: workspace.name,
          workspacePath: workspace.folderPath,
          runArchive: options.runHooks === true,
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
        await deps.teardownFolderWorkspacePtys(worktreeId, connectionId)
      }
      resolvedHostId =
        workspace.executionHostId ??
        (connectionId !== undefined ? getConnectionExecutionHostId(connectionId) : undefined)
      if (resolvedHostId === LOCAL_EXECUTION_HOST_ID && !parseWslUncPath(workspace.folderPath)) {
        const sleeping =
          store.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)?.sleepingAgentSessionsByPaneKey
        if (sleeping) {
          const pairs: CapturedDeletedWorkspaceSession[] = []
          for (const record of Object.values(sleeping)) {
            const id = record.providerSession.id.trim()
            if (record.worktreeId === worktreeId && id && isAiVaultAgent(record.agent)) {
              pairs.push({ agent: record.agent, providerSessionId: id })
            }
          }
          capturedSessions = normalizeCapturedDeletedWorkspaceSessions(pairs)
        }
      }
      // Twins share every record keyed by the id, so a twin added during teardown stops the delete here.
      assertUniqueIdWhenRequired(
        store,
        folderWorkspaceId,
        options,
        'Its terminals may already be stopped; nothing else was changed.'
      )
      refuseUnsavedDrafts()
      // Fired here (timing unchanged) but awaited at the end: the delete may
      // only resolve after the purge has landed. `folder:<uuid>` ids parse to
      // no filesystem path, so the pretrust drop inside the purge skips here —
      // safe: the folder itself stays and sibling workspaces may share its path.
      cleanupState = deps.cleanupRemovedFolderWorkspaceState(worktreeId)
    }
    const deleted = store.removeFolderWorkspace(folderWorkspaceId)
    if (deleted) {
      deps.notifyReposChanged()
      // The same removal a worktree announces, so its consumers end work held there too.
      if (workspace) {
        deps.emitWorktreeLifecycle({
          kind: 'removed',
          worktreeId: folderWorkspaceKey(folderWorkspaceId),
          path: workspace.folderPath,
          ...(resolvedHostId ? { hostId: resolvedHostId } : {}),
          ...(capturedSessions ? { capturedSessions } : {})
        })
        await store.flushPendingOrThrowAsync?.({ drainToStableGeneration: false }).catch(() => {})
      }
    }
    await cleanupState
    return {
      deleted,
      ...(archiveHookOverride ? { archiveHookOverride } : {}),
      ...(archiveHookSkipped ? { archiveHookSkipped } : {})
    }
  } finally {
    await gate?.finish(false)
  }
}
