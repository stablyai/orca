// Main moves editor tabs across partitions and writes only changed records, retaining in-memory views.

import type { LayoutClientVisibility } from '../../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { randomUUID } from 'node:crypto'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type {
  CommandOf,
  LayoutApplyOutcome
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { updateLegacyPersistence } from '../../../../shared/workspace-layout/persistence/workspace-layout-legacy-persistence'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import type { LoadedWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type {
  WorkspaceLayout,
  WorkspaceLayoutModel
} from '../../../../shared/workspace-layout/workspace-layout-model'
import { patchStoredSession } from '../../../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { applyLayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-commands'
import {
  heldLayoutLoadContext,
  heldLayoutOfModel,
  type PartitionHeldLayout
} from '../../loading-store/workspace-sessions/held-layouts'
import { loadSlicedLayout, withSliceViews } from '../pane-admission/layout-command-slice'
import { patchSlicedSession } from '../pane-admission/pane-admission-change'
import {
  isReplayingFullSlicedOracle,
  oracleMintId,
  oracleMintLeafId,
  oracleNow,
  runWithSlicedOracle,
  shouldStartSlicedOracle
} from '../pane-admission/sliced-command-load-oracle'

type PartitionSession = {
  hostId: WorkspaceSessionPartitionId
  session: WorkspaceSessionState
  /** In-memory views may be absent for this partition. */
  views?: PartitionHeldLayout
}

export type CrossPartitionTabMove = {
  value: LayoutApplyOutcome
  /** Null means no session changes. */
  sessions: { from: WorkspaceSessionState; to: WorkspaceSessionState } | null
  views?: { from: PartitionHeldLayout; to: PartitionHeldLayout }
}

function loadContext(partition: PartitionSession) {
  const { views } = partition
  return views
    ? { ...nameBasedLoadContext(), ...heldLayoutLoadContext(views) }
    : nameBasedLoadContext()
}

function withLoadedWorkspace(
  model: WorkspaceLayoutModel,
  key: string,
  workspace: WorkspaceLayout | undefined
): WorkspaceLayoutModel {
  const workspaces = { ...model.workspaces }
  if (workspace) {
    workspaces[key] = workspace
  } else {
    delete workspaces[key]
  }
  return { ...model, workspaces }
}

/** Patch changed loaded records back into stored form. */
function written(
  stored: WorkspaceSessionState,
  loaded: LoadedWorkspaceLayout,
  after: WorkspaceLayoutModel,
  sliced: boolean
): WorkspaceSessionState {
  const layout = updateLegacyPersistence(loaded.layout, after)
  const before = saveWorkspaceLayout(loaded)
  const saved = saveWorkspaceLayout({ ...loaded, layout })
  return sliced
    ? patchSlicedSession(stored, before, saved)
    : patchStoredSession(stored, before, saved)
}

export function moveTabAcrossPartitions(
  from: PartitionSession,
  to: PartitionSession,
  command: CommandOf<'moveTabToWorkspace'>,
  visibility?: LayoutClientVisibility,
  equalizeGroups?: boolean | readonly LayoutClientVisibility[]
): CrossPartitionTabMove {
  if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    shouldStartSlicedOracle(from.session, to.session)
  ) {
    return runWithSlicedOracle(
      'sliced-cross-partition-move',
      `${command.workspace}->${command.toWorkspace}`,
      () => moveTabAcrossPartitions(from, to, command, visibility, equalizeGroups)
    )
  }
  const fromLoad = loadSlicedLayout(
    from.hostId,
    from.session,
    [
      {
        workspace: command.workspace,
        tabIds: command.tabs.flatMap((move) => [move.tabId, move.newTabId]),
        leafIds: []
      }
    ],
    loadContext(from)
  )
  const toLoad = loadSlicedLayout(
    to.hostId,
    to.session,
    [
      {
        workspace: command.toWorkspace,
        tabIds: command.tabs.map((move) => move.newTabId),
        leafIds: [],
        groupIds: [command.groupId]
      }
    ],
    loadContext(to)
  )
  const forceFull =
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    isReplayingFullSlicedOracle()
  if ((!fromLoad.sliced || !toLoad.sliced) && !forceFull) {
    recordLayoutFallback('cross_partition_move.whole_partition_load')
  }
  const loadedFrom = fromLoad.loaded
  const loadedTo = toLoad.loaded
  if (!loadedFrom.layout.workspaces[command.workspace]) {
    return { value: { ok: false, code: 'workspace_not_found' }, sessions: null }
  }
  // Include both partitions so generated tab IDs cannot collide in either.
  const joined = withLoadedWorkspace(
    {
      ...loadedFrom.layout,
      workspaces: { ...loadedTo.layout.workspaces, ...loadedFrom.layout.workspaces }
    },
    command.toWorkspace,
    loadedTo.layout.workspaces[command.toWorkspace]
  )
  const moved = applyLayoutCommand(joined, command, {
    visibility,
    equalizeGroups,
    mintId:
      import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test' ? oracleMintId : randomUUID,
    mintLeafId:
      import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test'
        ? oracleMintLeafId
        : randomUUID,
    now: import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test' ? oracleNow : Date.now
  })
  if (!moved.ok) {
    return { value: { ok: false, code: moved.code }, sessions: null }
  }
  const value: LayoutApplyOutcome = { ok: true, result: moved.result }
  if (moved.model === joined) {
    return { value, sessions: null }
  }
  const fromAfter = withLoadedWorkspace(
    loadedFrom.layout,
    command.workspace,
    moved.model.workspaces[command.workspace]
  )
  const toAfter = withLoadedWorkspace(
    loadedTo.layout,
    command.toWorkspace,
    moved.model.workspaces[command.toWorkspace]
  )
  return {
    value,
    sessions: {
      from: written(from.session, loadedFrom, fromAfter, fromLoad.sliced),
      to: written(to.session, loadedTo, toAfter, toLoad.sliced)
    },
    ...(from.views && to.views
      ? {
          views: {
            from: fromLoad.sliced
              ? withSliceViews(from.views, loadedFrom.layout, heldLayoutOfModel(fromAfter))
              : heldLayoutOfModel(fromAfter),
            to: toLoad.sliced
              ? withSliceViews(to.views, loadedTo.layout, heldLayoutOfModel(toAfter))
              : heldLayoutOfModel(toAfter)
          }
        }
      : {})
  }
}
