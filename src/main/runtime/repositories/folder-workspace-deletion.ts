import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { projectGroupHookOwner } from '../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { resolveQualifiedFolderWorkspaceResult } from '../../../shared/folder-workspaces/folder-workspace-execution-host'
import { normalizeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { runtimeVisibleFolderWorkspace } from '../workspaces/catalog/runtime-visible-catalog'
import type { ArchiveHookOverride } from '../../../shared/worktree/removal/archive-hook-removal-gate'
import { UNSAVED_DRAFTS_REMOVAL_REFUSAL } from '../../../shared/worktree/removal/removal'
import { botHomeFolder } from '../../bots/bot-home'
import { gateFolderWorkspaceRemovalOnArchiveHook } from '../../workspaces/removal/folder-workspace-archive-hook'
import { worktreeRemovalLifetime } from '../../workspaces/removal/worktree-removal-lifetime'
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
  approvedArchiveHash?: string
  allowFailedArchiveHook?: boolean
  /** Bot homes are torn down by the bot's own delete, which checks for unsaved drafts only before it starts. */
  discardUnsavedDrafts?: boolean
  /** Internal-only: bot and bot-group teardown may remove their own home folder workspace. */
  allowBotHome?: boolean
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

type FolderWorkspaceRemovalResult = {
  deleted: boolean
  archiveHookRan?: boolean | null
  archiveHookOverride?: ArchiveHookOverride
}

const inFlightFolderWorkspaceRemovals = new Map<
  string,
  { optionsKey: string; promise: Promise<FolderWorkspaceRemovalResult> }
>()

function folderWorkspaceDeletionOptionsKey(options: FolderWorkspaceDeleteOptions): string {
  return JSON.stringify([
    options.requireUniqueId === true,
    options.runHooks === true ? 'run' : options.runHooks === false ? 'skip' : 'unset',
    options.approvedArchiveHash ?? '',
    options.allowFailedArchiveHook === true,
    options.discardUnsavedDrafts === true,
    options.allowBotHome === true
  ])
}

export function getInFlightFolderWorkspaceRemovalCount(): number {
  return inFlightFolderWorkspaceRemovals.size
}

export function resolveFolderArchiveTarget(
  deps: RuntimeProjectGroupDependencies,
  folderWorkspaceId: string
) {
  const store = deps.getStore()
  const unique = store?.getFolderWorkspace
    ? store.getFolderWorkspace(folderWorkspaceId, true)
    : undefined
  const workspace = unique ? runtimeVisibleFolderWorkspace(store, folderWorkspaceId) : null
  if (!store || !workspace) {
    return null
  }
  const group = store.getProjectGroup?.(workspace.projectGroupId)
  const hasExplicitHost =
    normalizeExecutionHostId(workspace.executionHostId) ||
    (!workspace.connectionId &&
      (normalizeExecutionHostId(group?.executionHostId) || group?.connectionId?.trim()))
  const selected = resolveQualifiedFolderWorkspaceResult(
    {
      folderWorkspaces: [workspace],
      projectGroups: hasExplicitHost ? (group ? [group] : []) : store.getProjectGroups?.(),
      repos: hasExplicitHost ? [] : store.getRepos()
    },
    folderWorkspaceId
  )
  return selected.kind === 'selected'
    ? { hostId: selected.value.hostId, owner: group ? projectGroupHookOwner(group) : null }
    : null
}

export function deleteFolderWorkspaceRow(
  deps: RuntimeProjectGroupDependencies,
  folderWorkspaceId: string,
  options: FolderWorkspaceDeleteOptions
): Promise<FolderWorkspaceRemovalResult> {
  const optionsKey = folderWorkspaceDeletionOptionsKey(options)
  const existing = inFlightFolderWorkspaceRemovals.get(folderWorkspaceId)
  if (existing) {
    if (existing.optionsKey === optionsKey) {
      return existing.promise
    }
    return Promise.reject(
      new Error(`Folder workspace deletion already in progress: ${folderWorkspaceId}`)
    )
  }
  const remove = () => removeFolderWorkspaceRow(deps, folderWorkspaceId, options)
  const promise = (
    options.runHooks === true ? worktreeRemovalLifetime.withPreparation(remove) : remove()
  ).finally(() => {
    if (inFlightFolderWorkspaceRemovals.get(folderWorkspaceId)?.promise === promise) {
      inFlightFolderWorkspaceRemovals.delete(folderWorkspaceId)
    }
  })
  inFlightFolderWorkspaceRemovals.set(folderWorkspaceId, { optionsKey, promise })
  return promise
}

async function removeFolderWorkspaceRow(
  deps: RuntimeProjectGroupDependencies,
  folderWorkspaceId: string,
  options: FolderWorkspaceDeleteOptions
): Promise<{
  deleted: boolean
  archiveHookRan?: boolean | null
  archiveHookOverride?: ArchiveHookOverride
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
  let archiveHookRan: boolean | null = false
  try {
    if (workspace) {
      const worktreeId = folderWorkspaceKey(folderWorkspaceId)
      const group = store
        .getProjectGroups?.()
        .find((entry) => entry.id === workspace.projectGroupId)
      const owner = group && projectGroupHookOwner(group)
      if (owner) {
        const gated = await gateFolderWorkspaceRemovalOnArchiveHook({
          repo: owner,
          worktreeId,
          displayName: workspace.name,
          workspacePath: workspace.folderPath,
          runArchive: options.runHooks === true,
          allowFailure: options.allowFailedArchiveHook === true,
          approvedArchiveHash: options.approvedArchiveHash,
          shutdownSignal: worktreeRemovalLifetime.signal,
          runtimeTarget: () => undefined
        })
        archiveHookOverride = gated.override
        archiveHookRan = gated.ran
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
          ...(workspace.executionHostId ? { hostId: workspace.executionHostId } : {})
        })
      }
    }
    await cleanupState
    return {
      deleted,
      ...(options.runHooks !== undefined ? { archiveHookRan } : {}),
      ...(archiveHookOverride ? { archiveHookOverride } : {})
    }
  } finally {
    await gate?.finish(false)
  }
}
