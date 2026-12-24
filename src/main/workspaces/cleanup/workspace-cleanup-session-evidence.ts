// What this host's saved session and its windows say about a workspace: unsaved editors and saved agents.
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { holdsUnsavedText } from '../../../shared/workspace-session/repeated-editor-files'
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
  runtime: OrcaRuntimeService,
  workspaceCount?: number
): (worktreeId: string) => CleanupSessionEvidence {
  if (workspaceCount === 1) {
    return (worktreeId) => readCleanupSession(store, runtime, worktreeId)
  }
  const session = store.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
  const dirtyEditors = dirtyEditorWorktreeKeys(session, runtime)
  const savedAgentTurnAt = savedAgentTurnAtByWorktreeKey(session)
  return (worktreeId) => {
    const key = worktreeIdentityKey(worktreeId)
    return { dirtyEditor: dirtyEditors.has(key), savedAgentTurnAt: savedAgentTurnAt.get(key) }
  }
}

/** Same answer for one workspace, without normalising the path of every saved agent. */
export function readCleanupSession(
  store: RuntimeStore,
  runtime: OrcaRuntimeService,
  worktreeId: string
): CleanupSessionEvidence {
  const session = store.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
  const key = worktreeIdentityKey(worktreeId)
  return {
    dirtyEditor: dirtyEditorWorktreeKeys(session, runtime).has(key),
    savedAgentTurnAt: savedAgentTurnAtByWorktreeKey(session, mayHaveIdentityKey(key)).get(key)
  }
}

/** False only when an id's identity key cannot be `key`; a doubtful id passes and gets the full comparison. */
function mayHaveIdentityKey(key: string): (worktreeId: string) => boolean {
  const keyEnd = key.charCodeAt(key.length - 1)
  return (worktreeId) => {
    const end = worktreeId.charCodeAt(worktreeId.length - 1)
    // Identity folding never changes a final a-z or 0-9; it can change any other ending.
    const endIsExact = (end >= 97 && end <= 122) || (end >= 48 && end <= 57)
    return !endIsExact || end === keyEnd
  }
}

/** Every connected window, this host's own included, reports its unsaved buffers; the session adds drafts no window holds open. */
function dirtyEditorWorktreeKeys(
  session: WorkspaceSessionState | undefined,
  runtime: OrcaRuntimeService
): Set<string> {
  const ids = new Set([...listClientUnsavedEditorWorktreeIds(runtime)].map(worktreeIdentityKey))
  for (const [worktreeId, files] of Object.entries(session?.openFilesByWorktree ?? {})) {
    if (files.some(holdsUnsavedText)) {
      ids.add(worktreeIdentityKey(worktreeId))
    }
  }
  return ids
}

/** The last turn of each workspace's newest agent with a saved resume, which outlives the row a reboot drops. */
function savedAgentTurnAtByWorktreeKey(
  session: WorkspaceSessionState | undefined,
  mayMatch?: (worktreeId: string) => boolean
): Map<string, number> {
  const turnAt = new Map<string, number>()
  const records = session?.sleepingAgentSessionsByPaneKey ?? {}
  for (const paneKey in records) {
    const record = records[paneKey]!
    if (mayMatch && !mayMatch(record.worktreeId)) {
      continue
    }
    const key = worktreeIdentityKey(record.worktreeId)
    // capturedAt is when the app quit, not when the agent last worked.
    const at = record.mainAgent?.stateStartedAt ?? record.updatedAt
    turnAt.set(key, Math.max(turnAt.get(key) ?? 0, at))
  }
  return turnAt
}
