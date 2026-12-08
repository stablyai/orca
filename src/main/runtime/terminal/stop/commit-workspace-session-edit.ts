// Durable edit of a host partition's WorkspaceSessionState.
// Under ORCA_LAYOUT_OWNER_IS_MAIN, avoids 2x structuredClone(12-16 MB) and unscoped full-partition
// normalization/SQLite rewrites for pure immutable sleep/resume edits while preserving fieldwise rollback.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../shared/workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type {
  DurableMutationOptions,
  DurableProfileStateMutation
} from '../../../persistence/loading-store/store-runtime-state'
import type { WrittenWorkspaceScope } from '../../../persistence/loading-store/workspace-sessions/workspace-session-write-listeners'
import { workspaceSessionPatchNeedsFullNormalization } from '../../../persistence/loading-store/workspace-sessions/terminal-session-cleanup'
import { sessionPatchWrittenScope } from '../../../persistence/session-patch-written-scope'
import { cloneWorkspaceSessionState } from '../../../persistence/restoring-sessions/session-owner-fields'
import { rollbackWorkspaceSessionAfterFailedAsyncWrite } from '../../../persistence/restoring-sessions/workspace-session-write-rollback'

export type SessionEditPorts = {
  read: (hostId: WorkspaceSessionPartitionId) => WorkspaceSessionState
  writeFull: (next: WorkspaceSessionState, hostId: WorkspaceSessionPartitionId) => void
  writePatch?: (
    patch: WorkspaceSessionPatch,
    hostId: WorkspaceSessionPartitionId,
    written?: WrittenWorkspaceScope
  ) => void
  runDurableMutation: <T>(
    mutate: () => DurableProfileStateMutation<T>,
    options?: DurableMutationOptions
  ) => Promise<T>
}

function diffTopLevelPatch(
  previous: WorkspaceSessionState,
  next: WorkspaceSessionState
): { patch: WorkspaceSessionPatch; hasDeletedField: boolean } {
  const prevRec: Record<string, unknown> = previous
  const nextRec: Record<string, unknown> = next
  const patch: Record<string, unknown> = {}
  let hasDeletedField = false
  for (const key of Object.keys(nextRec)) {
    if (nextRec[key] !== prevRec[key]) {
      patch[key] = nextRec[key]
    }
  }
  for (const key of Object.keys(prevRec)) {
    if (!Object.hasOwn(nextRec, key)) {
      hasDeletedField = true
      break
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: subset of keys copied from WorkspaceSessionState `next`.
  return { patch: patch as WorkspaceSessionPatch, hasDeletedField }
}

/** Durably replaces a host partition's session with `edit`'s result: null skips, an Error refuses. */
export async function commitWorkspaceSessionEditOnStore(
  getPorts: () => SessionEditPorts | null,
  hostId: WorkspaceSessionPartitionId,
  edit: (session: WorkspaceSessionState) => WorkspaceSessionState | Error | null
): Promise<void> {
  const initialPorts = getPorts()
  if (!initialPorts) {
    throw new Error('workspace_session_unavailable')
  }
  const refusal = await initialPorts.runDurableMutation<Error | undefined>(
    () => {
      // SAFETY: Keep the original late lookup and failure if this capability disappears.
      const live = getPorts()!
      const stored = live.read(hostId)
      const session = ORCA_LAYOUT_OWNER_IS_MAIN
        ? import.meta.env.MODE === 'test' || import.meta.env.MODE === 'e2e'
          ? Object.freeze(stored)
          : stored
        : cloneWorkspaceSessionState(stored)
      const next = edit(session)
      if (next instanceof Error) {
        return {
          value: next,
          persist: false,
          ...(ORCA_LAYOUT_OWNER_IS_MAIN ? { writtenHostIds: [] } : {})
        }
      }
      if (!next) {
        return {
          value: undefined,
          persist: false,
          ...(ORCA_LAYOUT_OWNER_IS_MAIN ? { writtenHostIds: [] } : {})
        }
      }
      let notifiedScopedPatch = false
      if (ORCA_LAYOUT_OWNER_IS_MAIN && live.writePatch) {
        const { patch, hasDeletedField } = diffTopLevelPatch(session, next)
        if (!hasDeletedField && Object.keys(patch).length === 0) {
          return { value: undefined, persist: 'if-dirty', writtenHostIds: [] }
        }
        if (!hasDeletedField && !workspaceSessionPatchNeedsFullNormalization(patch)) {
          const written = sessionPatchWrittenScope(session, patch)
          live.writePatch(patch, hostId, written)
          notifiedScopedPatch = written !== undefined
        } else {
          live.writeFull(next, hostId)
        }
      } else {
        live.writeFull(next, hostId)
      }
      const stagedRaw = live.read(hostId)
      const staged = ORCA_LAYOUT_OWNER_IS_MAIN ? stagedRaw : cloneWorkspaceSessionState(stagedRaw)
      return {
        value: undefined,
        // writePatch already delivered exact workspaces+refs to write listeners; passing [] avoids a second unscoped wipe.
        ...(ORCA_LAYOUT_OWNER_IS_MAIN
          ? { writtenHostIds: notifiedScopedPatch ? [] : [hostId] }
          : {}),
        rollback: () => {
          const rollbackPorts = getPorts()!
          const current = rollbackPorts.read(hostId)
          const rolledBack = rollbackWorkspaceSessionAfterFailedAsyncWrite(session, staged, current)
          if (rolledBack !== current) {
            rollbackPorts.writeFull(rolledBack, hostId)
          }
        }
      }
    },
    ORCA_LAYOUT_OWNER_IS_MAIN ? { batchable: true } : undefined
  )
  if (refusal) {
    throw refusal
  }
}
