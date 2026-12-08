// Apply batches of tab renames on a sliced partition load when main owns layout.

import { randomUUID } from 'node:crypto'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type {
  CommandOf,
  LayoutRefusalCode
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { applyLayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-commands'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { patchStoredSession } from '../../../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import type { WorkspaceLayoutModel } from '../../../../shared/workspace-layout/workspace-layout-model'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import { recordCleanCommittedSlice } from './committed-slice-projection'
import { loadRenamesLayout, slicedRecords } from './layout-command-slice'
import { runWithSlicedOracle, shouldStartSlicedOracle } from './sliced-command-load-oracle'
import type { PaneLayoutChange } from './terminal-pane-admission'

const RENAME_CONTEXT = { mintId: randomUUID, mintLeafId: randomUUID, now: Date.now }

function replacedWorkspaces(
  before: WorkspaceLayoutModel,
  after: WorkspaceLayoutModel
): Set<string> {
  const keys = new Set<string>()
  for (const key of Object.keys(after.workspaces)) {
    if (before.workspaces[key] !== after.workspaces[key]) {
      keys.add(key)
    }
  }
  return keys
}

/** Apply renames on one sliced (or fallback full) partition load; return each refused rename and code. */
export function applyRenamesToSession(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  renames: readonly CommandOf<'renameTab'>[]
): PaneLayoutChange<{ rename: CommandOf<'renameTab'>; code: LayoutRefusalCode }[]> {
  if (renames.length === 0) {
    return { value: [], session: null, workspaces: new Set() }
  }
  if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    shouldStartSlicedOracle(session)
  ) {
    return runWithSlicedOracle('sliced-renames-load', `renames(${renames.length})`, () =>
      applyRenamesToSession(hostId, session, renames)
    )
  }
  const { loaded, sliced } = loadRenamesLayout(hostId, session, renames, nameBasedLoadContext())
  if (!sliced) {
    recordLayoutFallback('batch_rename.whole_partition_load')
  }
  let layout = loaded.layout
  const refused: { rename: CommandOf<'renameTab'>; code: LayoutRefusalCode }[] = []
  for (const rename of renames) {
    const applied = applyLayoutCommand(layout, rename, RENAME_CONTEXT)
    if (applied.ok) {
      layout = applied.model
    } else {
      refused.push({ rename, code: applied.code })
    }
  }
  let nextSession: WorkspaceSessionState | null = null
  if (layout !== loaded.layout) {
    const after = saveWorkspaceLayout({ ...loaded, layout })
    if (sliced) {
      nextSession = slicedRecords(session, loaded, after)
    } else {
      const patched = patchStoredSession(session, saveWorkspaceLayout(loaded), after)
      nextSession = patched === session ? null : patched
    }
  }
  if (sliced && nextSession) {
    recordCleanCommittedSlice(
      nextSession,
      hostId,
      Object.keys(loaded.layout.workspaces),
      layout,
      nextSession
    )
  }
  return {
    value: refused,
    session: nextSession,
    workspaces: replacedWorkspaces(loaded.layout, layout)
  }
}
