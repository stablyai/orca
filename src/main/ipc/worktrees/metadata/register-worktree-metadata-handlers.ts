import { randomUUID } from 'node:crypto'
import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { WORKSPACE_LINEAGE_DOMAINS } from '../../../persistence/profile-save-domains'
import type { Store } from '../../../persistence/loading-store/store'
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
import { notifyWorktreesChanged } from '../worktree-remote'
import { parseWorktreeId } from '../paths/worktree-logic'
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

const WORKSPACE_LINEAGE_DOMAIN_SET: ReadonlySet<string> = new Set(WORKSPACE_LINEAGE_DOMAINS)
const lineageRevisionsByStore = new WeakMap<Store, { epoch: string; seq: number }>()

/** Monotonic lineage revision per store; null when a mock store lacks write notifications. */
function worktreeLineageRevision(store: Store): string | null {
  if (typeof store.onStateWritten !== 'function') {
    return null
  }
  let state = lineageRevisionsByStore.get(store)
  if (!state) {
    state = { epoch: randomUUID(), seq: 1 }
    const tracked = state
    store.onStateWritten((domains) => {
      if (
        domains === undefined ||
        domains.some((domain) => WORKSPACE_LINEAGE_DOMAIN_SET.has(domain))
      ) {
        tracked.seq += 1
      }
    })
    lineageRevisionsByStore.set(store, state)
  }
  return `${state.epoch}:${state.seq}`
}

export function registerWorktreeMetadataHandlers(
  context: WorktreeIpcContext,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const { mainWindow, store, runtime } = context
  ipc.handle(
    'worktrees:updateMeta',
    (
      _event,
      args: {
        worktreeId: string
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
      const meta = store.setWorktreeMeta(target, sanitizedUpdates)
      // Local optimistic state is current; notifying it would re-sort the sidebar (#209).
      if (args.updates.displayName !== undefined) {
        // Remote clients need rename pushes; per-click unread changes must remain event-free.
        runtime.notifyWorktreesChangedForRemoteClients(getRepoIdFromWorktreeId(args.worktreeId))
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
    const installationId = await runtime.readStoreInstallationId()
    // Read revision synchronously beside the lineage maps so mid-await mutations never carry a stale token.
    const revision = worktreeLineageRevision(store)
    return {
      lineage: store.getAllWorktreeLineage(),
      workspaceLineage: store.getAllWorkspaceLineage(),
      crossStoreLineage: store.getAllCrossStoreWorkspaceLineage(),
      installationId,
      ...(revision !== null ? { revision } : {})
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
      await runtime.updateManagedWorktreeMeta(args.worktreeId, {
        lineage:
          args.noParent === true
            ? { noParent: true, ...condition }
            : args.parentWorktreeId
              ? { parentWorktree: `id:${args.parentWorktreeId}`, ...condition }
              : undefined
      })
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
