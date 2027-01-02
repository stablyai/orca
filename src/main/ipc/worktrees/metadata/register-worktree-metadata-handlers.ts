import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { worktreeLineageRevision } from './worktree-lineage-revision'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { DiffCommentBaseMutation } from '#shared/file-review/diff-comment-mutation'
import { displayNameUpdatePinsLabel } from '#shared/worktree/metadata/display-name-provenance'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { stripOrcaProvenanceMetaUpdates } from '../../../workspaces/removal/worktree-removal-safety'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { isWorkspaceKey, worktreeWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { broadcastToFullWindowsOrFallback } from '../../../host/full-window-broadcast-port'
import type { WorktreeUnreadChange } from '#shared/worktree/metadata/worktree-unread-change'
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
import {
  hostWorktreeTarget,
  type HostWorktreeTarget
} from '#shared/worktree/host-qualified-identity'
import { linksNewHostedReview } from '#shared/worktree/hosted-review/hosted-review-links'
import { normalizeWorkspaceAttachmentUpdate } from '#shared/workspace-attachments/workspace-attachments'
import { readCurrentBranch } from '../../../git/worktrees/checkout/branch-switch-target'
import type { Store } from '../../../persistence/loading-store/store'
import { reviewLinkUpdates } from '../../../runtime/workspaces/metadata/runtime-managed-worktree-metadata'
import { invalidateWorktreeCatalogHeadsForRepo } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { readWorktreeGitUnlessWslStopped } from '../../filesystem/source-control/wsl-gated-worktree-git-read'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import {
  isWslMoveSourceHost,
  isWslMoveWorkspaceBlocked,
  shouldDropWslMoveProjectUpdate,
  wslMoveProjectRefForWorkspace
} from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { OWNER_RPC_CALLER_SCOPE } from '../../../runtime/rpc/callers/rpc-caller-scope'

/** Null when detached, unreadable or on a host this process cannot read. */
function readCheckedOutBranch(store: Store, target: HostWorktreeTarget): Promise<string | null> {
  return target.hostId === LOCAL_EXECUTION_HOST_ID
    ? readWorktreeGitUnlessWslStopped(
        store,
        parseWorktreeId(target.id).worktreePath,
        false,
        readCurrentBranch
      ).catch(() => null)
    : Promise.resolve(null)
}

export function registerWorktreeMetadataHandlers(
  context: WorktreeIpcContext,
  ipc: IpcHandleRegistrar
): void {
  const { mainWindow, store, runtime } = context
  ipc.handle(
    'worktrees:updateMeta',
    function updateMeta(
      event,
      args: {
        worktreeId: string
        executionHostId?: string
        updates: Partial<WorktreeMeta> & DiffCommentBaseMutation
      },
      checkedOutBranch?: string | null
    ): WorktreeMeta | null | Promise<WorktreeMeta | null> {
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
      const existing = store.peekWorktreeMetaForHost(target.id, target.hostId)
      const linksReview = linksNewHostedReview(
        normalizeWorkspaceAttachmentUpdate(existing, sanitizedUpdates),
        existing
      )
      const reviewBranch = sanitizedUpdates.reviewLinkBranch || checkedOutBranch
      if (linksReview && reviewBranch === undefined) {
        // Run every check above again, as the workspace can move or go during the read.
        return readCheckedOutBranch(store, target).then((branch) => updateMeta(event, args, branch))
      }
      if (linksReview) {
        // A cached listing can still name the previous branch and would clear this link.
        invalidateWorktreeCatalogHeadsForRepo(getRepoIdFromWorktreeId(args.worktreeId))
      }
      const previousIsPinned =
        sanitizedUpdates.isPinned !== undefined ? (existing?.isPinned ?? false) : undefined
      const meta = store.setWorktreeMeta(target, {
        ...sanitizedUpdates,
        ...(linksReview ? reviewLinkUpdates(existing ?? {}, sanitizedUpdates, reviewBranch) : {})
      })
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
      // Local optimistic state is current; notifying it would re-sort the sidebar (#209).
      if (
        args.updates.displayName !== undefined ||
        (previousIsPinned !== undefined && meta.isPinned !== previousIsPinned)
      ) {
        // Remote clients need rename/pin pushes; per-click unread changes must remain event-free.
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
