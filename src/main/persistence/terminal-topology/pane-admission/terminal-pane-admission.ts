// Persist runtime pane membership before spawning through the same layout model used by client commands.

import { randomUUID } from 'node:crypto'
import { planSplitWithdrawal, type SplitRollback } from './pending-split-ratios'
import type { TerminalPaneLayoutNode } from '#shared/workspace-layout/terminal-tab-types'
import { setPaneRatios } from '#shared/workspace-layout/commands/workspace-layout-pane-commands'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { PaneStartGuard } from '../../../../shared/workspace-layout/commands/workspace-layout-pane-outcomes'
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
import type { LoadedWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  paneKeyOf,
  type WorkspaceLayoutModel
} from '../../../../shared/workspace-layout/workspace-layout-model'
import type { LayoutClientVisibility } from '#shared/workspace-layout/client-views/workspace-layout-client-visibility'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { recordCleanCommittedSlice } from './committed-slice-projection'
import { leafHeldByOtherTab } from '../pane-moves/terminal-leaf-move'
import {
  followRemoteSessionAfterPaneClose,
  followRemoteSessionAfterPaneDetach
} from '../pane-moves/pane-remote-session-follow'
import { noteSlicedSessionPatch } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { closedIds, heldTabAdmission, takenIds } from './held-tab-pane-admission'
import { loadPaneChange, replacedWorkspaces, touchedRecords } from './pane-admission-change'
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
  | (CommandOf<'splitPane'> & { newLeafId: string; splitRollback?: SplitRollback })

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
  'isBindingLive' | 'retiresBinding' | 'visibility' | 'isStartConsumed' | 'leadChatOf'
> &
  PaneStartGuard & { equalizeGroups?: boolean | readonly LayoutClientVisibility[] }

function applyPaneMutation(
  hostId: WorkspaceSessionPartitionId,
  loaded: LoadedWorkspaceLayout,
  sliced: boolean,
  command: LayoutCommand,
  write: (after: WorkspaceSessionState) => WorkspaceSessionState | null,
  restoreRatios?: TerminalPaneLayoutNode
): PaneLayoutChange<LayoutApplyOutcome> {
  let committedModel: WorkspaceLayoutModel | null = null
  const change = applyToSession(
    loaded,
    command,
    false,
    {},
    (after, model) => {
      committedModel = model
      return write(after)
    },
    restoreRatios
  )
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
    admission.type === 'createTerminalTab' ? heldTabAdmission(loaded.layout, admission) : null
  if (held) {
    return { value: held, session: null }
  }
  const change = applyPaneMutation(hostId, loaded, sliced, admission, write)
  if (admission.type === 'splitPane' && admission.splitRollback && change.session) {
    admission.splitRollback.before =
      session.terminalLayoutsByTabId?.[admission.tabId]?.root ?? undefined
    admission.splitRollback.admitted =
      change.session.terminalLayoutsByTabId?.[admission.tabId]?.root ?? undefined
  }
  return { ...change, value: change.value.ok ? 'admitted' : change.value.code }
}

export function withdrawPaneFromSession(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  pane: CommandOf<'closePane'> & { splitRollback?: SplitRollback }
): PaneLayoutChange<LayoutRefusalCode | null> {
  const restore = pane.splitRollback
    ? planSplitWithdrawal(
        pane.splitRollback,
        pane.leafId,
        session.terminalLayoutsByTabId?.[pane.tabId]?.root
      )
    : undefined
  const withdraw = (): PaneLayoutChange<LayoutRefusalCode | null> => {
    const { loaded, sliced, write } = loadPaneChange(hostId, session, {
      workspace: pane.workspace,
      tabIds: [pane.tabId],
      leafIds: [pane.leafId]
    })
    const change = applyPaneMutation(hostId, loaded, sliced, pane, write, restore?.root)
    return { ...change, value: change.value.ok ? null : change.value.code }
  }
  const change =
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    shouldStartSlicedOracle(session)
      ? runWithSlicedOracle('sliced-pane-withdraw', `${pane.type}@${pane.workspace}`, withdraw)
      : withdraw()
  if (change.session) {
    restore?.commit()
  }
  return change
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
  const { loaded, sliced, stored } = loadLayoutCommand(hostId, session, command, context)
  if (command.type === 'movePaneToTab') {
    // The slice includes every workspace sharing the leaf, before duplicate IDs are repaired.
    const source = stored.unifiedTabs?.[command.workspace]?.find((tab) => tab.id === command.tabId)
    if (leafHeldByOtherTab(stored, source?.entityId ?? command.tabId, command.leafId)) {
      return { value: { ok: false, code: 'pane_in_other_tab' }, session: null }
    }
  }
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
      session,
      followRemoteSessionAfterPaneClose(command, session, pruned.session)
    )
    if (sliced && !pruned.pruned && next !== patched) {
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

/** Central admission prevents any create path from resurrecting a closed tab. */
function applyToSession(
  loaded: LoadedWorkspaceLayout,
  command: LayoutCommand,
  keepsViews: boolean,
  live: LayoutLiveContext,
  write: (
    after: WorkspaceSessionState,
    model: WorkspaceLayoutModel
  ) => WorkspaceSessionState | null,
  restoreRatios?: TerminalPaneLayoutNode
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
  if (
    restoreRatios &&
    command.type === 'closePane' &&
    applied.ok &&
    applied.model !== loaded.layout
  ) {
    const restored = setPaneRatios(applied.model, {
      type: 'setPaneRatios',
      workspace: command.workspace,
      tabId: command.tabId,
      root: restoreRatios
    })
    if (restored.ok) {
      applied.model = restored.model
    }
  }
  // An unchanged model writes, publishes and reloads nothing; its effects (a live start) still run.
  const changed = applied.ok && applied.model !== loaded.layout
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
