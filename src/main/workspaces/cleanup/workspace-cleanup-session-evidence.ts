// What this host's saved session and its windows say about a workspace: unsaved editors and saved agents.
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { worktreeIdentityKey } from '../../../shared/worktree/id'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { listClientUnsavedEditorWorktreeIds } from './workspace-cleanup-client-unsaved-editors'

export type CleanupSessionEvidence = {
  dirtyEditor: boolean
  /** Undefined when no agent here has a saved resume. */
  savedAgentTurnAt: number | undefined
}

/** Reads a workspace's unsaved editors and saved agents, both keyed by identity so path spellings match. */
export function readCleanupSessions(
  store: RuntimeStore,
  runtime: OrcaRuntimeService
): (worktreeId: string) => CleanupSessionEvidence {
  const session = store.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
  const dirtyEditors = dirtyEditorWorktreeKeys(session, runtime)
  const savedAgentTurnAt = savedAgentTurnAtByWorktreeKey(session)
  return (worktreeId) => {
    const key = worktreeIdentityKey(worktreeId)
    return { dirtyEditor: dirtyEditors.has(key), savedAgentTurnAt: savedAgentTurnAt.get(key) }
  }
}

/** Every connected window, this host's own included, reports its unsaved buffers; the session adds drafts no window holds open. */
function dirtyEditorWorktreeKeys(
  session: WorkspaceSessionState | undefined,
  runtime: OrcaRuntimeService
): Set<string> {
  const ids = new Set([...listClientUnsavedEditorWorktreeIds(runtime)].map(worktreeIdentityKey))
  for (const [worktreeId, files] of Object.entries(session?.openFilesByWorktree ?? {})) {
    if (files.some((file) => file.dirtyDraftContent !== undefined)) {
      ids.add(worktreeIdentityKey(worktreeId))
    }
  }
  return ids
}

/** The last turn of each workspace's newest agent with a saved resume, which outlives the row a reboot drops. */
function savedAgentTurnAtByWorktreeKey(
  session: WorkspaceSessionState | undefined
): Map<string, number> {
  const turnAt = new Map<string, number>()
  for (const record of Object.values(session?.sleepingAgentSessionsByPaneKey ?? {})) {
    const key = worktreeIdentityKey(record.worktreeId)
    // capturedAt is when the app quit, not when the agent last worked.
    const at = record.mainAgent?.stateStartedAt ?? record.updatedAt
    turnAt.set(key, Math.max(turnAt.get(key) ?? 0, at))
  }
  return turnAt
}
