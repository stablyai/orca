// Durable edit of a host partition's WorkspaceSessionState.
// Under ORCA_LAYOUT_OWNER_IS_MAIN, avoids 2x structuredClone(12-16 MB) and unscoped full-partition
// normalization/SQLite rewrites for pure immutable sleep/resume edits while preserving fieldwise rollback.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../shared/workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { rowShareRef } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import type { WrittenWorkspaceScope } from '../../../persistence/loading-store/workspace-sessions/workspace-session-write-listeners'
import { workspaceSessionPatchNeedsFullNormalization } from '../../../persistence/loading-store/workspace-sessions/terminal-session-cleanup'
import { cloneWorkspaceSessionState } from '../../../persistence/restoring-sessions/session-owner-fields'
import { rollbackWorkspaceSessionAfterFailedAsyncWrite } from '../../../persistence/restoring-sessions/workspace-session-write-rollback'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

type SessionEditStore = Pick<
  RuntimeStore,
  'getWorkspaceSession' | 'setWorkspaceSession' | 'patchWorkspaceSession' | 'runDurableMutation'
>

const SCOPED_RESUME_FIELDS = new Set<string>([
  'sleepingAgentSessionsByPaneKey',
  'terminalPtyIncarnationsByPaneKey'
])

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

function writtenScopeForResumePatch(
  previous: WorkspaceSessionState,
  next: WorkspaceSessionState,
  patch: WorkspaceSessionPatch
): WrittenWorkspaceScope | undefined {
  const fields = Object.keys(patch)
  if (fields.length === 0 || !fields.every((field) => SCOPED_RESUME_FIELDS.has(field))) {
    return undefined
  }
  const workspaces = new Set<string>()
  const refs = new Set<string>()
  const addPaneRef = (paneKey: string, tabId?: string) => {
    const resolvedTabId = tabId ?? parsePaneKey(paneKey)?.tabId
    if (resolvedTabId) {
      refs.add(rowShareRef(resolvedTabId))
    }
  }
  if (Object.hasOwn(patch, 'sleepingAgentSessionsByPaneKey')) {
    const prevMap = previous.sleepingAgentSessionsByPaneKey ?? {}
    const nextMap = next.sleepingAgentSessionsByPaneKey ?? {}
    for (const paneKey of new Set([...Object.keys(prevMap), ...Object.keys(nextMap)])) {
      const before = prevMap[paneKey]
      const after = nextMap[paneKey]
      if (before === after) {
        continue
      }
      if (before?.worktreeId) {
        workspaces.add(before.worktreeId)
      }
      if (after?.worktreeId) {
        workspaces.add(after.worktreeId)
      }
      addPaneRef(paneKey, after?.tabId ?? before?.tabId)
    }
  }
  if (Object.hasOwn(patch, 'terminalPtyIncarnationsByPaneKey')) {
    const prevMap = previous.terminalPtyIncarnationsByPaneKey ?? {}
    const nextMap = next.terminalPtyIncarnationsByPaneKey ?? {}
    for (const paneKey of new Set([...Object.keys(prevMap), ...Object.keys(nextMap)])) {
      if (prevMap[paneKey] !== nextMap[paneKey]) {
        addPaneRef(paneKey)
      }
    }
  }
  return { workspaces, ...(refs.size > 0 ? { refs } : {}) }
}

/** Durably replaces a host partition's session with `edit`'s result: null skips, an Error refuses. */
export async function commitWorkspaceSessionEditOnStore(
  getStore: () => SessionEditStore | null | undefined,
  hostId: WorkspaceSessionPartitionId,
  edit: (session: WorkspaceSessionState) => WorkspaceSessionState | Error | null
): Promise<void> {
  const initialStore = getStore()
  if (
    !initialStore?.getWorkspaceSession ||
    !initialStore.setWorkspaceSession ||
    !initialStore.runDurableMutation
  ) {
    throw new Error('workspace_session_unavailable')
  }
  const refusal = await initialStore.runDurableMutation<Error | undefined>(() => {
    // SAFETY: Keep the original late lookup and failure if this capability disappears.
    const liveStore = getStore()!
    const stored = liveStore.getWorkspaceSession!(hostId)
    const session = ORCA_LAYOUT_OWNER_IS_MAIN ? stored : cloneWorkspaceSessionState(stored)
    const next = edit(session)
    if (next instanceof Error) {
      return { value: next, persist: false }
    }
    if (!next) {
      return { value: undefined, persist: false }
    }
    if (ORCA_LAYOUT_OWNER_IS_MAIN && liveStore.patchWorkspaceSession) {
      const { patch, hasDeletedField } = diffTopLevelPatch(session, next)
      if (!hasDeletedField && !workspaceSessionPatchNeedsFullNormalization(patch)) {
        const written = writtenScopeForResumePatch(session, next, patch)
        liveStore.patchWorkspaceSession(patch, hostId, written)
      } else {
        liveStore.setWorkspaceSession!(next, hostId)
      }
    } else {
      liveStore.setWorkspaceSession!(next, hostId)
    }
    const stagedRaw = liveStore.getWorkspaceSession!(hostId)
    const staged = ORCA_LAYOUT_OWNER_IS_MAIN ? stagedRaw : cloneWorkspaceSessionState(stagedRaw)
    return {
      value: undefined,
      rollback: () => {
        const rollbackStore = getStore()!
        const current = rollbackStore.getWorkspaceSession!(hostId)
        const rolledBack = rollbackWorkspaceSessionAfterFailedAsyncWrite(session, staged, current)
        if (rolledBack !== current) {
          rollbackStore.setWorkspaceSession!(rolledBack, hostId)
        }
      }
    }
  })
  if (refusal) {
    throw refusal
  }
}
