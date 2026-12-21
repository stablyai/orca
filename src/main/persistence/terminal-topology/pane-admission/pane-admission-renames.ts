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
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { recordCleanCommittedSlice } from './committed-slice-projection'
import { loadSlicedLayout, slicedRecords } from './layout-command-slice'
import { replacedWorkspaces, touchedRecords } from './pane-admission-change'
import { runWithSlicedOracle, shouldStartSlicedOracle } from './sliced-command-load-oracle'
import type { PaneLayoutChange } from './terminal-pane-admission'
import type { LayoutClientVisibility } from '../../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'

const RENAME_CONTEXT = { mintId: randomUUID, mintLeafId: randomUUID, now: Date.now }

/** Apply renames on one sliced (or fallback full) partition load; return each refused rename and code. */
export function applyRenamesToSession(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  renames: readonly CommandOf<'renameTab'>[],
  visibility?: LayoutClientVisibility
): PaneLayoutChange<{ rename: CommandOf<'renameTab'>; code: LayoutRefusalCode }[]> {
  if (renames.length === 0) {
    return { value: [], session: null, workspaces: new Set() }
  }
  if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    shouldStartSlicedOracle(session)
  ) {
    return runWithSlicedOracle('sliced-renames-load', `renames(${renames.length})`, () =>
      applyRenamesToSession(hostId, session, renames, visibility)
    )
  }
  const { loaded, sliced } = loadSlicedLayout(
    hostId,
    session,
    renames.map((rename) => ({
      workspace: rename.workspace,
      tabIds: [rename.tabId],
      leafIds: []
    })),
    nameBasedLoadContext(),
    'batch_rename.whole_partition_load'
  )
  let layout = loaded.layout
  const currentVisibility = visibility?.resolve ? visibility.resolve(layout) : visibility
  const refused: { rename: CommandOf<'renameTab'>; code: LayoutRefusalCode }[] = []
  for (const rename of renames) {
    const applied = applyLayoutCommand(layout, rename, {
      ...RENAME_CONTEXT,
      visibility: currentVisibility
    })
    if (applied.ok) {
      layout = applied.model
    } else {
      refused.push({ rename, code: applied.code })
    }
  }
  let nextSession: WorkspaceSessionState | null = null
  if (layout !== loaded.layout) {
    const after = saveWorkspaceLayout({ ...loaded, layout })
    nextSession = sliced
      ? slicedRecords(session, loaded, after)
      : touchedRecords(session, loaded, after)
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
