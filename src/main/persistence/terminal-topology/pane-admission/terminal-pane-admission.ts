// Persist runtime pane membership before spawning through the same layout model used by client commands.

import { randomUUID } from 'node:crypto'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { locatePane } from '../../../../shared/workspace-layout/commands/workspace-layout-command-steps'
import type {
  CommandOf,
  LayoutApplyOutcome,
  LayoutCommand,
  LayoutContext,
  LayoutEffects,
  LayoutRefusalCode
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { applyLayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-commands'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import type { LoadedWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  paneKeyOf,
  type WorkspaceLayoutModel
} from '../../../../shared/workspace-layout/workspace-layout-model'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { patchStoredSession } from '../../../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import { recordCleanCommittedSlice } from './committed-slice-projection'
import {
  followRemoteSessionAfterPaneClose,
  followRemoteSessionAfterPaneDetach
} from '../pane-moves/pane-remote-session-follow'
import { noteSlicedSessionPatch } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import { closedIds, heldTabAdmission, takenIds } from './held-tab-pane-admission'
import { loadPaneChange } from './pane-admission-change'
import {
  loadLayoutCommand,
  pruneClosedTabTombstonesForCommand,
  slicedRecords,
  withSliceViews
} from './layout-command-slice'
import {
  heldLayoutLoadContext,
  heldLayoutOfModel,
  type PartitionHeldLayout
} from '../../loading-store/workspace-sessions/held-layouts'
import {
  oracleMintId,
  oracleMintLeafId,
  oracleNow,
  runWithSlicedOracle,
  shouldStartSlicedOracle
} from './sliced-command-load-oracle'

export type TerminalPaneAdmission =
  | (CommandOf<'createTerminalTab'> & { tabId: string; leafId: string })
  | (CommandOf<'splitPane'> & { newLeafId: string })

/** exists attaches without rewriting layout. */
export type TerminalPaneAdmissionOutcome = 'admitted' | 'exists' | LayoutRefusalCode

/** Null session means unchanged; views remain in memory. */
export type PaneLayoutChange<T> = {
  value: T
  session: WorkspaceSessionState | null
  views?: PartitionHeldLayout
  /** Run after persistence; never expose effects in replies. */
  effects?: LayoutEffects
  /** The workspaces whose layout the change replaced; absent means any. */
  workspaces?: ReadonlySet<string>
  /** The layout after the command, for in-write observers (window ownership commits). */
  model?: WorkspaceLayoutModel
}

/** Runtime facts unavailable from stored layout. */
export type LayoutLiveContext = Pick<
  LayoutContext,
  'isBindingLive' | 'retiresBinding' | 'visibility' | 'isStartConsumed'
>

function applyPaneMutation(
  hostId: WorkspaceSessionPartitionId,
  loaded: LoadedWorkspaceLayout,
  sliced: boolean,
  command: LayoutCommand,
  write?: (after: WorkspaceSessionState) => WorkspaceSessionState | null
): PaneLayoutChange<LayoutApplyOutcome> {
  let committedModel: WorkspaceLayoutModel | null = null
  const change = applyToSession(loaded, command, false, {}, (after, model) => {
    committedModel = model
    return write ? write(after) : after
  })
  if (sliced) {
    recordCleanCommittedSlice(
      change.session,
      hostId,
      Object.keys(loaded.layout.workspaces),
      committedModel
    )
  }
  return change
}

export function admitPaneToSession(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  admission: TerminalPaneAdmission
): PaneLayoutChange<TerminalPaneAdmissionOutcome> {
  if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    shouldStartSlicedOracle(session)
  ) {
    return runWithSlicedOracle(
      'sliced-pane-admission',
      `${admission.type}@${admission.workspace}`,
      () => admitPaneToSession(hostId, session, admission)
    )
  }
  const leafId = admission.type === 'createTerminalTab' ? admission.leafId : admission.newLeafId
  const { loaded, sliced, write } = loadPaneChange(hostId, session, {
    workspace: admission.workspace,
    tabIds: [admission.tabId],
    leafIds: admission.type === 'createTerminalTab' ? [leafId] : [admission.leafId, leafId],
    groupIds: admission.type === 'createTerminalTab' ? [admission.groupId] : undefined
  })
  const workspace = loaded.layout.workspaces[admission.workspace]
  if (workspace && locatePane(workspace, paneKeyOf(admission.tabId, leafId))) {
    return { value: 'exists', session: null }
  }
  const held =
    ORCA_LAYOUT_OWNER_IS_MAIN && admission.type === 'createTerminalTab'
      ? heldTabAdmission(loaded.layout, admission)
      : null
  if (held) {
    return { value: held, session: null }
  }
  const change = applyPaneMutation(hostId, loaded, sliced, admission, write)
  return { ...change, value: change.value.ok ? 'admitted' : change.value.code }
}

export function withdrawPaneFromSession(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  pane: CommandOf<'closePane'>
): PaneLayoutChange<LayoutRefusalCode | null> {
  if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    shouldStartSlicedOracle(session)
  ) {
    return runWithSlicedOracle('sliced-pane-withdraw', `${pane.type}@${pane.workspace}`, () =>
      withdrawPaneFromSession(hostId, session, pane)
    )
  }
  const { loaded, sliced, write } = loadPaneChange(hostId, session, {
    workspace: pane.workspace,
    tabIds: [pane.tabId],
    leafIds: [pane.leafId]
  })
  const change = applyPaneMutation(hostId, loaded, sliced, pane, write)
  return { ...change, value: change.value.ok ? null : change.value.code }
}

function touchedRecords(
  session: WorkspaceSessionState,
  loaded: LoadedWorkspaceLayout,
  after: WorkspaceSessionState
): WorkspaceSessionState | null {
  const patched = patchStoredSession(session, saveWorkspaceLayout(loaded), after)
  return patched === session ? null : patched
}

/** Mint IDs in main and rewrite only changed records, preserving unnormalized untouched rows. */
export function applyCommandToSession(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  command: LayoutCommand,
  /** In-memory views absent from saved sessions. */
  views?: PartitionHeldLayout,
  live: LayoutLiveContext = {}
): PaneLayoutChange<LayoutApplyOutcome> {
  if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    shouldStartSlicedOracle(session)
  ) {
    return runWithSlicedOracle('sliced-command-load', `${command.type}@${command.workspace}`, () =>
      applyCommandToSession(hostId, session, command, views, live)
    )
  }
  const context = views
    ? { ...nameBasedLoadContext(), ...heldLayoutLoadContext(views) }
    : nameBasedLoadContext()
  const { loaded, sliced } = loadLayoutCommand(hostId, session, command, context)
  const taken = takenIds(loaded.layout, command)
  if (taken) {
    return { value: taken, session: null }
  }
  let prunedElsewhere = false
  let committedModel: WorkspaceLayoutModel | null = null
  let patchedSession: WorkspaceSessionState | null = null
  const change = applyToSession(loaded, command, views !== undefined, live, (after, model) => {
    const patched = sliced
      ? slicedRecords(session, loaded, after)
      : touchedRecords(session, loaded, after)
    if (!patched) {
      return null
    }
    const pruned = pruneClosedTabTombstonesForCommand(command, patched)
    prunedElsewhere = pruned.pruned
    const next = followRemoteSessionAfterPaneDetach(
      command,
      followRemoteSessionAfterPaneClose(command, session, pruned.session)
    )
    if (ORCA_LAYOUT_OWNER_IS_MAIN && sliced && !pruned.pruned && next !== patched) {
      noteSlicedSessionPatch(patched, next, [])
    }
    if (sliced && !pruned.pruned && next === pruned.session) {
      committedModel = model
      patchedSession = patched
    }
    return next
  })
  const withViews =
    sliced && views && change.views
      ? { ...change, views: withSliceViews(views, loaded.layout, change.views) }
      : change
  if (!prunedElsewhere) {
    recordCleanCommittedSlice(
      withViews.session,
      hostId,
      Object.keys(loaded.layout.workspaces),
      committedModel,
      patchedSession
    )
  }
  // Pruned closed-tab records can belong to any workspace.
  return prunedElsewhere ? { ...withViews, workspaces: undefined } : withViews
}

/** Apply renames on one partition load; return each refused rename and code. */
export function applyRenamesToSession(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  renames: readonly CommandOf<'renameTab'>[]
): PaneLayoutChange<{ rename: CommandOf<'renameTab'>; code: LayoutRefusalCode }[]> {
  recordLayoutFallback('batch_rename.whole_partition_load')
  const loaded = loadWorkspaceLayoutWithoutReport(hostId, session, nameBasedLoadContext())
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
  return {
    value: refused,
    session:
      layout === loaded.layout
        ? null
        : touchedRecords(session, loaded, saveWorkspaceLayout({ ...loaded, layout })),
    workspaces: replacedWorkspaces(loaded.layout, layout)
  }
}

const RENAME_CONTEXT = { mintId: randomUUID, mintLeafId: randomUUID, now: Date.now }

/** Central admission prevents any create path from resurrecting a closed tab. */
function applyToSession(
  loaded: LoadedWorkspaceLayout,
  command: LayoutCommand,
  keepsViews: boolean,
  live: LayoutLiveContext,
  write: (
    after: WorkspaceSessionState,
    model: WorkspaceLayoutModel
  ) => WorkspaceSessionState | null = (after) => after
): PaneLayoutChange<LayoutApplyOutcome> {
  const closed = closedIds(loaded.layout, command)
  if (closed) {
    return { value: closed, session: null }
  }
  const applied = applyLayoutCommand(loaded.layout, command, {
    ...live,
    mintId:
      import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test' ? oracleMintId : randomUUID,
    mintLeafId:
      import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test'
        ? oracleMintLeafId
        : randomUUID,
    now: import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test' ? oracleNow : Date.now,
    droppedLeafReason: 'live-edit'
  })
  // An unchanged model writes, publishes and reloads nothing; its effects (a live start) still run.
  const changed = applied.ok && (!ORCA_LAYOUT_OWNER_IS_MAIN || applied.model !== loaded.layout)
  return applied.ok
    ? {
        value: { ok: true, result: applied.result },
        session: changed
          ? write(saveWorkspaceLayout({ ...loaded, layout: applied.model }), applied.model)
          : null,
        effects: applied.effects,
        workspaces: replacedWorkspaces(loaded.layout, applied.model),
        model: applied.model,
        ...(keepsViews && changed ? { views: heldLayoutOfModel(applied.model) } : {})
      }
    : { value: { ok: false, code: applied.code }, session: null }
}

/** Commands share untouched workspaces with the loaded model, so a replaced object is a written workspace. */
function replacedWorkspaces(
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
