import { createFolderWorkspaceCreateAction } from './folder-workspace-creation'
import { createFolderWorkspaceDeleteAction } from './folder-workspace-removal'
import { assertWorkspaceAttachmentWriteCapability } from '../../runtime/workspace-links/runtime-workspace-attachment-capabilities'
import { getWorkspaceAttachments } from '../../../../shared/workspace-attachments/workspace-attachments'
import type { AppState, AppStoreGet, AppStoreSet } from '../types'
import { WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { assertRuntimeEnvironmentCapability } from '../../runtime/rpc/compatibility/runtime-capability-proof'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { getRuntimeTargetHostId } from '../../runtime/rpc/targets/runtime-client-target'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { findFolderWorkspaceOwner } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import {
  getFolderWorkspaceUpdateCoordinator,
  type FolderWorkspaceUpdateField
} from './folder-workspace-update-coordinator'
import type { RepoSlice } from '../repos/repo-state'
import {
  folderWorkspaceOwnerTarget,
  folderWorkspaceUpdateInvalidatesPathStatus,
  mergeFolderWorkspaceUpdateResponse
} from './folder-workspace-routing'
import {
  getFolderWorkspaceUpdateIdentity,
  reconcileFailedFolderWorkspaceUpdate
} from './folder-workspace-catalog'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspaces/folder-workspace-host-id'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { isLocalSharedUnreadUpdate } from '../slices/workspace-attention/shared-workspace-unread'
import { selectFolderWorkspaces } from '../workspaces/catalog/workspace-record-fields'
import {
  ownsWorkspaceStatusCatalog,
  statusRelocationTarget
} from '@/web/runtime/client/web-active-environment-ref'
import { selectFolderWorkspaceOnHost } from '../workspaces/catalog/folder-workspace-record-index'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { WorkspaceStatusRelocation } from '#shared/rpc-contract/workspaces/workspace-status-relocation'

function unchangedStatus(workspace: FolderWorkspace, move: WorkspaceStatusRelocation) {
  return (
    workspace.workspaceStatus === move.from &&
    (workspace.workspaceStatusRevision ?? 0) === move.revision
  )
}

function relocationFailed(workspace: FolderWorkspace, move?: WorkspaceStatusRelocation) {
  return move && (workspace.createdAt !== move.createdAt || unchangedStatus(workspace, move))
}

function folderRelocation(
  source: FolderWorkspace | undefined,
  from: string | undefined,
  to: string | undefined,
  catalogOnOwner: boolean
) {
  if (!from) {
    return undefined
  }
  if (!source || !to) {
    throw new Error('Missing source or destination for folder status relocation')
  }
  return {
    from,
    to,
    catalogOnOwner,
    revision: source.workspaceStatusRevision ?? 0,
    createdAt: source.createdAt
  }
}

/** Folder create/update/delete bodies; createRepoSlice loads them on first call. Update and delete
 *  take the store as it was when the caller invoked them, since they read it before their first await. */
export type FolderWorkspaceMutationBodies = {
  createFolderWorkspace: RepoSlice['createFolderWorkspace']
  updateFolderWorkspace: (
    callState: AppState,
    ...args: Parameters<RepoSlice['updateFolderWorkspace']>
  ) => ReturnType<RepoSlice['updateFolderWorkspace']>
  deleteFolderWorkspace: (
    callState: AppState,
    ...args: Parameters<RepoSlice['deleteFolderWorkspace']>
  ) => ReturnType<RepoSlice['deleteFolderWorkspace']>
}

export function createFolderWorkspaceMutationActions(
  set: AppStoreSet,
  get: AppStoreGet
): FolderWorkspaceMutationBodies {
  return {
    createFolderWorkspace: createFolderWorkspaceCreateAction(set, get),

    updateFolderWorkspace: async (callState, folderWorkspaceId, updates, options) => {
      const folderWorkspaceUpdates = getFolderWorkspaceUpdateCoordinator(get)
      const state = callState
      const executionHostId =
        options?.executionHostId ??
        (state.activeWorktreeId === folderWorkspaceKey(folderWorkspaceId)
          ? (state.activeWorkspaceExecutionHostId ?? undefined)
          : undefined)
      const existingWorkspace = findFolderWorkspaceOwner(state, folderWorkspaceId, executionHostId)
      if (!existingWorkspace) {
        return false
      }
      // Why: owner-scoped mutations must not follow whichever runtime happens to be focused.
      const target = folderWorkspaceOwnerTarget(state, folderWorkspaceId, executionHostId)
      if (!target) {
        return false
      }
      const ownerHostId = executionHostId ?? getRuntimeTargetHostId(target)
      // Shared-agent unread marks stay local; the owner's host refuses writes and owns its own marks.
      if (isSharedBotHost(ownerHostId) && isLocalSharedUnreadUpdate(updates)) {
        set((s) => ({
          folderWorkspaces: selectFolderWorkspaces(s).map((workspace) =>
            workspace.id === folderWorkspaceId &&
            getFolderWorkspaceHostId(workspace, s.projectGroups) === ownerHostId
              ? { ...workspace, ...updates }
              : workspace
          )
        }))
        return true
      }
      const sourceWorkspace = selectFolderWorkspaceOnHost(state, folderWorkspaceId, ownerHostId)
      if (
        updates.linkedItems !== undefined &&
        updates.linkedItemsBase === undefined &&
        sourceWorkspace
      ) {
        updates = {
          ...updates,
          linkedItemsBase: getWorkspaceAttachments({
            linkedItems: sourceWorkspace.linkedItems,
            linkedWorkItem: sourceWorkspace.linkedTask,
            linkedTaskSourceContext: sourceWorkspace.linkedTaskSourceContext
          })
        }
      }
      const updateIdentity = getFolderWorkspaceUpdateIdentity(ownerHostId, folderWorkspaceId)
      if (target.kind === 'environment' && updates.linkedItems !== undefined) {
        await assertWorkspaceAttachmentWriteCapability(target, updates)
      }
      // Why: same gate as folderWorkspace.create — an older paired runtime would drop the Jira link silently.
      if (
        target.kind === 'environment' &&
        (updates.linkedTask?.provider === 'jira' ||
          updates.linkedTaskSourceContext?.provider === 'jira')
      ) {
        await assertRuntimeEnvironmentCapability(
          target.environmentId,
          WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY,
          'Update the remote runtime to link Jira'
        )
      }
      const updateTicket = folderWorkspaceUpdates.begin(
        updateIdentity,
        Object.keys(updates) as FolderWorkspaceUpdateField[]
      )
      try {
        const relocateStatus = folderRelocation(
          sourceWorkspace,
          options?.previousStatus,
          updates.workspaceStatus,
          ownsWorkspaceStatusCatalog(target)
        )
        const updated =
          target.kind === 'local' && !relocateStatus
            ? await window.api.folderWorkspaces.update({ folderWorkspaceId, updates })
            : (
                await callRuntimeRpc(
                  relocateStatus ? statusRelocationTarget(target) : target,
                  'folderWorkspace.update',
                  relocateStatus
                    ? { folderWorkspaceId, updates: {}, relocateStatus, requireUniqueId: true }
                    : { folderWorkspaceId, updates },
                  { timeoutMs: 15_000, expectedEnvironmentRuntimeId: options?.relocationRuntimeId }
                )
              ).folderWorkspace
        if (!updated || relocationFailed(updated, relocateStatus)) {
          await reconcileFailedFolderWorkspaceUpdate({
            target,
            folderWorkspaceId,
            updateIdentity,
            ownerHostId,
            ticket: updateTicket,
            coordinator: folderWorkspaceUpdates,
            set,
            get
          })
          return false
        }
        if (
          (updates.diffComments !== undefined && updated.diffComments === undefined) ||
          (updates.linkedItems !== undefined && updated.linkedItems === undefined)
        ) {
          // Older hosts can strip optional fields; reconcile instead of reporting an unsaved edit.
          await reconcileFailedFolderWorkspaceUpdate({
            target,
            folderWorkspaceId,
            updateIdentity,
            ownerHostId,
            ticket: updateTicket,
            coordinator: folderWorkspaceUpdates,
            set,
            get
          })
          return false
        }
        const latestFields = folderWorkspaceUpdates.latestFields(updateIdentity, updateTicket)
        const catalogChanged = folderWorkspaceUpdates.catalogChanged(updateIdentity, updateTicket)
        if (latestFields.length > 0) {
          set((s) => {
            const current = selectFolderWorkspaceOnHost(s, folderWorkspaceId, ownerHostId)
            if (
              !current ||
              (relocateStatus &&
                (current.createdAt !== relocateStatus.createdAt ||
                  !unchangedStatus(current, relocateStatus)))
            ) {
              return s
            }
            return {
              folderWorkspaces: selectFolderWorkspaces(s).map((workspace) =>
                workspace === current
                  ? mergeFolderWorkspaceUpdateResponse(workspace, updated, latestFields, {
                      rejectOlderResponse: catalogChanged
                    })
                  : workspace
              ),
              ...(folderWorkspaceUpdateInvalidatesPathStatus(latestFields)
                ? { folderWorkspacePathStatuses: {} }
                : {})
            }
          })
        }
        return true
      } catch (err) {
        console.error('Failed to update folder workspace:', err)
        await reconcileFailedFolderWorkspaceUpdate({
          target,
          folderWorkspaceId,
          updateIdentity,
          ownerHostId,
          ticket: updateTicket,
          coordinator: folderWorkspaceUpdates,
          set,
          get
        })
        return false
      } finally {
        folderWorkspaceUpdates.finish(updateIdentity, updateTicket)
      }
    },

    deleteFolderWorkspace: createFolderWorkspaceDeleteAction(set, get)
  }
}
