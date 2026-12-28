import { createFolderWorkspaceCreateAction } from './folder-workspace-creation'
import { createFolderWorkspaceDeleteAction } from './folder-workspace-removal'
import { assertWorkspaceAttachmentWriteCapability } from '../../runtime/workspace-links/runtime-workspace-attachment-capabilities'
import { getWorkspaceAttachments } from '../../../../shared/workspace-attachments/workspace-attachments'
import type { AppState, AppStoreGet, AppStoreSet } from '../types'
import {
  WORKSPACE_STATUS_RELOCATION_CAPABILITY,
  WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY
} from '../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import {
  assertRuntimeEnvironmentCapability,
  runtimeEnvironmentCapabilityProof
} from '../../runtime/rpc/compatibility/runtime-capability-proof'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { hostRouteForAuthority } from '../../runtime/rpc/targets/runtime-client-target'
import {
  captureHostIdentityFence,
  isHostIdentityFenceCurrent
} from '../../runtime/rpc/environment-revisions/host-identity-fence'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getExecutionHostIdForFolderWorkspace } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import {
  getFolderWorkspaceUpdateCoordinator,
  type FolderWorkspaceUpdateField
} from './folder-workspace-update-coordinator'
import type { FolderWorkspaceUpdates, RepoSlice } from '../repos/repo-state'
import {
  folderWorkspaceUpdateInvalidatesPathStatus,
  mergeFolderWorkspaceUpdateResponse
} from './folder-workspace-routing'
import {
  getFolderWorkspaceUpdateIdentity,
  reconcileFailedFolderWorkspaceUpdate,
  resolveFolderUpdateRow
} from './folder-workspace-catalog'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { isLocalSharedUnreadUpdate } from '../slices/workspace-attention/shared-workspace-unread'
import { selectFolderWorkspaces } from '../workspaces/catalog/workspace-record-fields'
import {
  ownsWorkspaceStatusCatalog,
  statusRelocationTarget
} from '@/web/runtime/client/web-active-environment-ref'
import {
  resolveQualifiedIndexedFolderWorkspace,
  selectFolderWorkspaceOnHost
} from '../workspaces/catalog/folder-workspace-record-index'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { WorkspaceStatusRelocation } from '#shared/rpc-contract/workspaces/workspace-status-relocation'

function unchangedStatus(workspace: FolderWorkspace, move: WorkspaceStatusRelocation) {
  return (
    workspace.workspaceStatus === move.from &&
    (workspace.workspaceStatusRevision ?? 0) === move.revision
  )
}

function confirmedFolderUpdate(
  source: FolderWorkspace,
  updated: FolderWorkspace | null,
  updates: FolderWorkspaceUpdates,
  move?: WorkspaceStatusRelocation
): updated is FolderWorkspace {
  if (!updated || updated.id !== source.id || updated.createdAt !== source.createdAt) {
    return false
  }
  if (move) {
    return (
      (updated.workspaceStatusRevision ?? 0) > (move.revision ?? 0) &&
      (!move.operationId ||
        updated.workspaceStatusMoveId !== move.operationId ||
        updated.workspaceStatus === move.to)
    )
  }
  return (
    (updates.workspaceStatus === undefined ||
      updated.workspaceStatus === updates.workspaceStatus) &&
    (updates.diffComments === undefined || updated.diffComments !== undefined) &&
    (updates.linkedItems === undefined || updated.linkedItems !== undefined)
  )
}

async function folderWriteEndpoint(
  target: ReturnType<typeof hostRouteForAuthority>['target'],
  updates: FolderWorkspaceUpdates,
  runtimeId?: string
) {
  const endpoint = updates.workspaceStatus === undefined ? target : statusRelocationTarget(target)
  if (updates.workspaceStatus === undefined || endpoint.kind !== 'environment' || runtimeId) {
    return { endpoint, expectedEnvironmentRuntimeId: runtimeId }
  }
  const proof = await runtimeEnvironmentCapabilityProof(
    endpoint.environmentId,
    WORKSPACE_STATUS_RELOCATION_CAPABILITY
  )
  return proof.supported ? { endpoint, expectedEnvironmentRuntimeId: proof.runtimeId } : null
}

function folderRelocation(
  source: FolderWorkspace,
  from: string | undefined,
  to: string | undefined,
  catalogOnOwner: boolean,
  operationId?: string
) {
  if (!from) {
    return undefined
  }
  if (!to) {
    throw new Error('Missing destination for folder status relocation')
  }
  return {
    from,
    to,
    catalogOnOwner,
    operationId,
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
      let executionHostId = options?.executionHostId
      if (!executionHostId && updates.workspaceStatus !== undefined) {
        // Neither local fallback nor the active selection identifies a hostless status edit.
        const source = resolveQualifiedIndexedFolderWorkspace(state, folderWorkspaceId)
        if (source.kind !== 'selected') {
          return false
        }
        executionHostId = source.value.hostId
      } else if (
        !executionHostId &&
        state.activeWorktreeId === folderWorkspaceKey(folderWorkspaceId)
      ) {
        executionHostId = state.activeWorkspaceExecutionHostId ?? undefined
      }
      const owner = resolveOwner(state, {
        workspaceId: folderWorkspaceKey(folderWorkspaceId),
        hostId: executionHostId
      })
      if (owner.kind !== 'resolved') {
        return false
      }
      const route = hostRouteForAuthority(owner.owner)
      const { target } = route
      const ownerHostId =
        executionHostId ?? getExecutionHostIdForFolderWorkspace(state, folderWorkspaceId)
      const sourceWorkspace = selectFolderWorkspaceOnHost(state, folderWorkspaceId, ownerHostId)
      if (
        !sourceWorkspace ||
        (updates.workspaceStatus !== undefined && sourceWorkspace.connectionResolved === false)
      ) {
        return false
      }
      const fence = captureHostIdentityFence(route)
      // Shared-agent unread marks stay local; the owner's host refuses writes and owns its own marks.
      if (isSharedBotHost(ownerHostId) && isLocalSharedUnreadUpdate(updates)) {
        set((s) => {
          const current = selectFolderWorkspaceOnHost(s, folderWorkspaceId, ownerHostId)
          return {
            folderWorkspaces: selectFolderWorkspaces(s).map((workspace) =>
              workspace === current ? { ...workspace, ...updates } : workspace
            )
          }
        })
        return true
      }
      if (updates.linkedItems !== undefined && updates.linkedItemsBase === undefined) {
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
      const write = await folderWriteEndpoint(target, updates, options?.relocationRuntimeId)
      if (!write) {
        return false
      }
      const { endpoint, expectedEnvironmentRuntimeId } = write
      const updateTicket = folderWorkspaceUpdates.begin(
        updateIdentity,
        Object.keys(updates) as FolderWorkspaceUpdateField[]
      )
      const reconcile = () =>
        reconcileFailedFolderWorkspaceUpdate({
          fence,
          createdAt: sourceWorkspace.createdAt,
          folderWorkspaceId,
          updateIdentity,
          ownerHostId,
          ticket: updateTicket,
          coordinator: folderWorkspaceUpdates,
          set,
          get
        })
      try {
        if (!isHostIdentityFenceCurrent(fence)) {
          return false
        }
        const statusOwner =
          updates.workspaceStatus === undefined
            ? undefined
            : { hostId: route.at, createdAt: sourceWorkspace.createdAt }
        // An inferred owner may be the only row in a stale window, but no longer on the host.
        const requireUniqueId =
          statusOwner && (!options?.executionHostId || Object.keys(updates).length > 1)
            ? true
            : undefined
        const relocateStatus = folderRelocation(
          sourceWorkspace,
          options?.previousStatus,
          updates.workspaceStatus,
          ownsWorkspaceStatusCatalog(target),
          options?.relocationId
        )
        const updated =
          endpoint.kind === 'local' && !relocateStatus
            ? await window.api.folderWorkspaces.update({
                folderWorkspaceId,
                updates,
                statusOwner,
                requireUniqueId
              })
            : (
                await callRuntimeRpc(
                  endpoint,
                  'folderWorkspace.update',
                  {
                    folderWorkspaceId,
                    updates: relocateStatus ? {} : updates,
                    relocateStatus,
                    statusOwner,
                    requireUniqueId
                  },
                  { timeoutMs: 15_000, expectedEnvironmentRuntimeId }
                )
              ).folderWorkspace
        if (!isHostIdentityFenceCurrent(fence)) {
          return false
        }
        if (!confirmedFolderUpdate(sourceWorkspace, updated, updates, relocateStatus)) {
          await reconcile()
          return false
        }
        const latestFields = folderWorkspaceUpdates.latestFields(updateIdentity, updateTicket)
        const catalogChanged = folderWorkspaceUpdates.catalogChanged(updateIdentity, updateTicket)
        if (latestFields.length > 0) {
          set((s) => {
            const selected = resolveFolderUpdateRow(s, folderWorkspaceId, ownerHostId, route)
            const current = selected.kind === 'selected' ? selected.value.workspace : undefined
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
        await reconcile()
        return false
      } finally {
        folderWorkspaceUpdates.finish(updateIdentity, updateTicket)
      }
    },

    deleteFolderWorkspace: createFolderWorkspaceDeleteAction(set, get)
  }
}
