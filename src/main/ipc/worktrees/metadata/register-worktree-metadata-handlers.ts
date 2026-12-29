import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import {
  assertRelocationDestination,
  WorkspaceStatusRelocation
} from '#shared/rpc-contract/workspaces/workspace-status-relocation'
import { DEFAULT_WORKSPACE_STATUS_ID } from '#shared/workspace/status/workspace-statuses'
import { worktreeLineageRevision } from './worktree-lineage-revision'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { DiffCommentBaseMutation } from '../../../../shared/file-review/diff-comment-mutation'
import { displayNameUpdatePinsLabel } from '../../../../shared/worktree/metadata/display-name-provenance'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { stripOrcaProvenanceMetaUpdates } from '../../../workspaces/removal/worktree-removal-safety'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import {
  isWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { broadcastToFullWindowsOrFallback } from '../../../host/full-window-broadcast-port'
import type { WorktreeUnreadChange } from '../../../../shared/worktree/metadata/worktree-unread-change'
import type { WorktreeDiffCommentsChange } from '#shared/worktree/metadata/worktree-diff-comments-change'
import { notifyWorktreesChanged } from '../../../workspaces/catalog/worktree-change-notifications'
import { parseWorktreeId } from '../../../workspaces/paths/worktree-logic'
import {
  writeWorktreeSortOrder,
  type WorktreeSortOrderRequest
} from '../../../persistence/worktree-sort-order-write'
import { readBranchRenameFailureOutputForDisplay } from '../../../agent-hooks/first-work/branch-rename-failure-output'
import { normalizeLinkedWorkItemFields } from '../ipc-context-schemas'
import { isRemovedFolderWorkspaceInstance } from '../../../workspaces/catalog/folder-workspace-meta-presence'
import { resolveWorktreeMetaOwner } from '../../../persistence/host-qualified-worktree-meta'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import {
  isWslMoveSourceHost,
  isWslMoveWorkspaceBlocked,
  shouldDropWslMoveProjectUpdate,
  wslMoveProjectRefForWorkspace
} from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { OWNER_RPC_CALLER_SCOPE } from '../../../runtime/rpc/callers/rpc-caller-scope'

export function registerWorktreeMetadataHandlers(
  context: WorktreeIpcContext,
  ipc: IpcHandleRegistrar
): void {
  const { mainWindow, store, runtime } = context
  ipc.handle(
    'worktrees:updateMeta',
    (
      _event,
      args: {
        worktreeId: string
        relocateStatus?: WorkspaceStatusRelocation
        executionHostId?: string
        updates: Partial<WorktreeMeta> & DiffCommentBaseMutation
      }
    ) => {
      const executionHostId =
        args.executionHostId === undefined
          ? undefined
          : parseExecutionHostId(args.executionHostId)?.id
      if (args.executionHostId !== undefined && !executionHostId) {
        throw new Error('Invalid execution host identity.')
      }
      if (
        isWslMoveSourceHost(executionHostId) &&
        shouldDropWslMoveProjectUpdate(
          store,
          wslMoveProjectRefForWorkspace(args.worktreeId),
          args.updates
        )
      ) {
        return null
      }
      const validatedUpdates = normalizeLinkedWorkItemFields(args.updates)
      const updates =
        validatedUpdates.displayName !== undefined
          ? {
              ...validatedUpdates,
              // Persist label provenance on the host rather than trusting renderer metadata.
              displayNameIsPinned: displayNameUpdatePinsLabel(validatedUpdates.displayName),
              pendingFirstAgentMessageRename: false,
              firstAgentMessageRenameError: null
            }
          : validatedUpdates
      const sanitizedUpdates = stripOrcaProvenanceMetaUpdates(updates)
      delete sanitizedUpdates.workspaceStatusMoveId
      // Late terminal activity must not resurrect a removed folder instance (#22712).
      if (isRemovedFolderWorkspaceInstance(store, args.worktreeId, executionHostId)) {
        return null
      }
      const target = executionHostId
        ? hostWorktreeTarget({ id: args.worktreeId, hostId: executionHostId })
        : resolveWorktreeMetaOwner(store, args.worktreeId)
      if (!target) {
        return null
      }
      if (args.relocateStatus) {
        const move = WorkspaceStatusRelocation.parse(args.relocateStatus)
        if (Object.keys(args.updates).length) {
          throw new Error('Send a status relocation separately from other edits.')
        }
        const current = store.getWorktreeMetaForHost(target.id, target.hostId)
        if (
          current?.instanceId !== move.instanceId ||
          (current?.workspaceStatusRevision ?? 0) !== (move.revision ?? 0) ||
          (current?.workspaceStatus ?? DEFAULT_WORKSPACE_STATUS_ID) !== move.from
        ) {
          return current ?? null
        }
        assertRelocationDestination(move, store.getUI().workspaceStatuses)
        sanitizedUpdates.workspaceStatus = move.to
        sanitizedUpdates.workspaceStatusMoveId = move.operationId
      }
      const meta = store.setWorktreeMeta(target, sanitizedUpdates)
      if (sanitizedUpdates.isUnread !== undefined) {
        const change: WorktreeUnreadChange = {
          worktreeId: args.worktreeId,
          hostId: target.hostId,
          isUnread: meta.isUnread
        }
        broadcastToFullWindowsOrFallback(mainWindow, 'worktrees:unreadChanged', change)
      }
      if (
        sanitizedUpdates.diffComments !== undefined ||
        args.updates.deliveredDiffCommentSnapshots !== undefined
      ) {
        const change: WorktreeDiffCommentsChange = {
          worktreeId: args.worktreeId,
          hostId: target.hostId,
          diffComments: meta.diffComments ?? []
        }
        broadcastToFullWindowsOrFallback(mainWindow, 'worktrees:diffCommentsChanged', change)
      }
      if (sanitizedUpdates.workspaceStatus !== undefined) {
        notifyWorktreesChanged(mainWindow, getRepoIdFromWorktreeId(args.worktreeId))
      }
      if (args.updates.displayName !== undefined) {
        // Remote clients need rename pushes; per-click unread changes must remain event-free.
        runtime.parts.events.notifyWorktreesChangedForRemoteClients(
          getRepoIdFromWorktreeId(args.worktreeId)
        )
      }
      return meta
    }
  )

  ipc.handle('worktrees:listLineage', async (_event, args?: { sinceRevision?: string }) => {
    const initialRevision = worktreeLineageRevision(store)
    if (
      initialRevision !== null &&
      typeof args?.sinceRevision === 'string' &&
      args.sinceRevision === initialRevision
    ) {
      return { unchanged: true, revision: initialRevision }
    }
    const installationId = await runtime.parts.host.readStoreInstallationId()
    // Read revision synchronously beside the lineage maps so mid-await mutations never carry a stale token.
    const revision = worktreeLineageRevision(store)
    return {
      lineage: store.getAllWorktreeLineage(),
      workspaceLineage: store.getAllWorkspaceLineage(),
      crossStoreLineage: store.getAllCrossStoreWorkspaceLineage(),
      installationId,
      // Why: an unread installation id is transient; a revision here would pin it until lineage next changes.
      ...(revision !== null && installationId !== undefined ? { revision } : {})
    }
  })

  ipc.handle(
    'worktrees:updateLineage',
    async (
      _event,
      args: {
        worktreeId: string
        parentWorktreeId?: string
        noParent?: boolean
        ifParentWorkspace?: string
      }
    ) => {
      const condition =
        typeof args.ifParentWorkspace === 'string'
          ? { ifParentWorkspace: args.ifParentWorkspace }
          : {}
      await runtime.parts.workspaces.updateManagedWorktreeMeta(
        args.worktreeId,
        {
          lineage:
            args.noParent === true
              ? { noParent: true, ...condition }
              : args.parentWorktreeId
                ? { parentWorktree: `id:${args.parentWorktreeId}`, ...condition }
                : undefined
        },
        OWNER_RPC_CALLER_SCOPE
      )
      // A folder workspace has no repo; the runtime already announced its folder change.
      if (!isWorkspaceKey(args.worktreeId)) {
        notifyWorktreesChanged(mainWindow, parseWorktreeId(args.worktreeId).repoId)
      }
      return {
        lineage: store.getWorktreeLineage(args.worktreeId) ?? null,
        workspaceLineage: store.getWorkspaceLineage(worktreeWorkspaceKey(args.worktreeId)) ?? null
      }
    }
  )

  ipc.handle('worktrees:persistSortOrder', (_event, args: WorktreeSortOrderRequest) => {
    if (!Array.isArray(args?.orderedIds) || args.orderedIds.length === 0) {
      return
    }
    writeWorktreeSortOrder(
      store,
      args,
      (worktreeId) => isWslMoveWorkspaceBlocked(store, worktreeId),
      Date.now()
    )
  })

  ipc.handle('worktrees:getBranchRenameFailureOutput', (_event, args: { worktreeId: string }) => {
    if (typeof args?.worktreeId !== 'string' || args.worktreeId.length === 0) {
      return null
    }
    return readBranchRenameFailureOutputForDisplay(args.worktreeId)
  })
}
