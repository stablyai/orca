// Write a pane admission's change back: a sliced load patches key by key, a whole load keeps its build's write.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  loadWorkspaceLayoutWithoutReport,
  workspaceKeys
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { noteSlicedSessionPatch } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import type { LoadedWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  patchStoredSession,
  type TouchedSessionRecords
} from '../../../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import type { WorkspaceLayoutModel } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { loadPaneCommandLayout, type PaneCommandIds } from './pane-admission-slice-load'
import { rewriteSliceRecords } from './pane-admission-slice-records'
import { isReplayingFullSlicedOracle, noteSliceUsedForOracle } from './sliced-command-load-oracle'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A slice saves only its own records, so a map it first fills or empties patches key by key; replacing or dropping it would lose other workspaces' entries. */
export function patchSlicedSession(
  stored: WorkspaceSessionState,
  before: WorkspaceSessionState,
  after: WorkspaceSessionState,
  touched?: TouchedSessionRecords
): WorkspaceSessionState {
  const sides: [Record<string, unknown>, Record<string, unknown>] = [{ ...before }, { ...after }]
  const emptied: string[] = []
  for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const [was, is] = [sides[0][field], sides[1][field]]
    if ((was === undefined && isRecord(is)) || (isRecord(was) && is === undefined)) {
      sides[0][field] ??= {}
      sides[1][field] ??= {}
      if (is === undefined) {
        emptied.push(field)
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: copies of saved sessions with absent maps made empty.
  const [from, to] = sides as unknown as [WorkspaceSessionState, WorkspaceSessionState]
  const workspaces = [
    ...new Set([...Object.keys(from.tabsByWorktree ?? {}), ...Object.keys(to.tabsByWorktree ?? {})])
  ]
  const patched = patchStoredSession(stored, from, to, touched, workspaces)
  // The whole save drops an emptied map only once no workspace holds an entry.
  const fields: Record<string, unknown> = patched
  const dropped = emptied.filter((field) => {
    const map = fields[field]
    return isRecord(map) && Object.keys(map).length === 0
  })
  const sliceKeys = [...new Set([...workspaceKeys(from), ...workspaceKeys(to)])]
  if (dropped.length === 0) {
    noteSlicedSessionPatch(stored, patched, sliceKeys)
    return patched
  }
  const trimmed: Record<string, unknown> = { ...patched }
  dropped.forEach((field) => delete trimmed[field])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the patched session minus empty maps.
  const result = trimmed as unknown as WorkspaceSessionState
  noteSlicedSessionPatch(stored, result, sliceKeys)
  return result
}

export function touchedRecords(
  session: WorkspaceSessionState,
  loaded: LoadedWorkspaceLayout,
  after: WorkspaceSessionState
): WorkspaceSessionState | null {
  const patched = patchStoredSession(session, saveWorkspaceLayout(loaded), after)
  return patched === session ? null : patched
}

/** Commands share untouched workspaces with the loaded model, so a replaced object is a written workspace. */
export function replacedWorkspaces(
  before: WorkspaceLayoutModel,
  after: WorkspaceLayoutModel
): Set<string> {
  const keys = new Set<string>()
  for (const key of new Set([
    ...Object.keys(before.workspaces),
    ...Object.keys(after.workspaces)
  ])) {
    if (before.workspaces[key] !== after.workspaces[key]) {
      keys.add(key)
    }
  }
  return keys
}

/**
 * Each build keeps its own write, narrowed to the slice: window-owned builds rewrite what they loaded,
 * main-owned builds patch only what the command changed so Loader normalizations stay unwritten
 * (workspace-layout-record-patch.ts).
 */
export function loadPaneChange(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  ids: PaneCommandIds
): {
  loaded: LoadedWorkspaceLayout
  sliced: boolean
  write?: (after: WorkspaceSessionState) => WorkspaceSessionState | null
} {
  const { loaded, slice } =
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    isReplayingFullSlicedOracle()
      ? {
          loaded: loadWorkspaceLayoutWithoutReport(hostId, session, nameBasedLoadContext()),
          slice: undefined
        }
      : loadPaneCommandLayout(hostId, session, ids)
  if ((import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') && slice !== undefined) {
    noteSliceUsedForOracle()
  }
  const sliced = slice !== undefined
  if (!slice && !ORCA_LAYOUT_OWNER_IS_MAIN) {
    return { loaded, sliced }
  }
  return {
    loaded,
    sliced,
    write: (after) => {
      const before = saveWorkspaceLayout(loaded)
      const patched = !slice
        ? patchStoredSession(session, before, after)
        : ORCA_LAYOUT_OWNER_IS_MAIN
          ? patchSlicedSession(session, before, after)
          : rewriteSliceRecords(patchSlicedSession(session, before, after), slice, after)
      return patched === session ? null : patched
    }
  }
}
