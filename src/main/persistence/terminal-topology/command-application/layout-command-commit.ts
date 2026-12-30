// Apply routed-partition commands first while carrying in-memory editor views through saved-session loads.

import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type {
  CommandOf,
  LayoutApplyOutcome,
  LayoutCommand,
  LayoutCommandResult,
  LayoutEffects
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import {
  paneKeyOf,
  type WorkspaceLayout
} from '../../../../shared/workspace-layout/workspace-layout-model'
import type { TerminalLeafMoveRequest } from '../../../../shared/workspace-layout/terminal-topology/terminal-leaf-move'
import type { BatchableDurableProfileStateMutation } from '../../loading-store/store-runtime-state'
import { keepWslMoveFrozenSessionsForStore } from '../../moving-wsl-projects/terminal-state/wsl-move-session-freeze'
import {
  applyCommandToSession,
  type LayoutLiveContext,
  type PaneLayoutChange
} from '../pane-admission/terminal-pane-admission'
import {
  refileSshLeases,
  writeMovedLeafProfileRecords,
  writeRekeyedProfileRecords
} from '../pane-moves/terminal-leaf-move'
import { leafIdsOf } from '#shared/workspace-layout/commands/workspace-layout-command-steps'
import { movesWholeTab } from '#shared/workspace-layout/commands/workspace-layout-whole-tab-move'
import { writeRestorable } from './restorable-write'
import { assignWorkspaceSessionPartition } from '../pane-ownership/terminal-topology-membership'
import {
  resolveWindowPaneDetach,
  type WindowPaneDetachCommand
} from '../pane-moves/window-pane-detach'
import type { TerminalTopologyCommitContext } from '../terminal-topology-commit'

export type LayoutCommandRun = {
  live?: LayoutLiveContext
  /** Stop replacements before writing; false preserves existing bindings. */
  stopBeforeWrite?: (ptyIds: readonly string[]) => boolean
  noteEffects?: (effects: LayoutEffects) => void
  /**
   * Runs inside a write that changes the layout, before main publishes it; false vetoes the write.
   * Must not throw. A write that changes nothing does not call it.
   */
  onApplied?: (
    result: LayoutCommandResult,
    workspace: WorkspaceLayout | undefined
  ) => boolean | void
  /** Inside the write too: the terminals a tab took to another workspace, before any window draws it there. */
  /** Returns what undoes it, run only when the layout itself is put back. */
  onTabMoved?: (panes: readonly MovedTabPane[]) => () => void
}

export type MovedTabPane = { paneKey: string; ptyId: string | null }

function movedTabPanes(
  workspace: WorkspaceLayout | undefined,
  tabId: string | undefined
): MovedTabPane[] {
  const tab = workspace?.tabs.find((entry) => entry.id === tabId)
  return tab?.kind === 'terminal'
    ? leafIdsOf(tab).map((leafId) => ({
        paneKey: paneKeyOf(tab.entityId, leafId),
        ptyId: workspace?.leaves?.[leafId]?.ptyId ?? null
      }))
    : []
}

// Preserve quiesced WSL rows.
export function keepFrozen(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  context: TerminalTopologyCommitContext
): WorkspaceSessionState {
  return hostId === LOCAL_EXECUTION_HOST_ID
    ? keepWslMoveFrozenSessionsForStore(session, context.getSession(hostId))
    : session
}

/** Validate all partition holders before one atomic detach write. */
export function commitWindowPaneDetach(
  hostIds: readonly WorkspaceSessionPartitionId[],
  command: WindowPaneDetachCommand,
  context: TerminalTopologyCommitContext,
  run: LayoutCommandRun = {}
): BatchableDurableProfileStateMutation<LayoutApplyOutcome> {
  const resolved = resolveWindowPaneDetach(
    context.hostIds().map((hostId) => ({ hostId, session: context.getSession(hostId) })),
    hostIds,
    command
  )
  if (resolved && 'code' in resolved) {
    return { value: { ok: false, code: resolved.code }, persist: false }
  }
  const committed = commitLayoutCommand(hostIds, resolved?.command ?? command, context, run)
  if (!resolved || !committed.value.ok || committed.persist === false) {
    return committed
  }
  return withMovedPaneRecords(
    committed,
    {
      worktreeId: command.workspace,
      sourceTabId: resolved.sourceEntityId,
      targetTabId: resolved.command.windowDetach.tabId,
      leafId: command.leafId,
      ptyId: resolved.command.windowDetach.ptyId
    },
    context
  )
}

function withMovedPaneRecords(
  committed: BatchableDurableProfileStateMutation<LayoutApplyOutcome>,
  move: TerminalLeafMoveRequest,
  context: TerminalTopologyCommitContext
): BatchableDurableProfileStateMutation<LayoutApplyOutcome> {
  const restores = writeMovedLeafProfileRecords(move, context)
  return {
    ...committed,
    rollback: () => {
      restores.forEach((restore) => restore())
      committed.rollback?.()
    }
  }
}

export function unchangedPaneStart(
  hostIds: readonly WorkspaceSessionPartitionId[],
  command: CommandOf<'startPane'>,
  context: TerminalTopologyCommitContext,
  live: LayoutLiveContext
): PaneLayoutChange<LayoutApplyOutcome> | undefined {
  let routed: PaneLayoutChange<LayoutApplyOutcome> | undefined
  for (const hostId of hostIds) {
    const { change } = changeIn(hostId, command, context, live)
    if (
      !change.value.ok ||
      change.session !== null ||
      change.views !== undefined ||
      change.effects?.stopPtyIds.length ||
      change.effects?.stoppedPtys?.length
    ) {
      return undefined
    }
    routed ??= change
  }
  return routed
}

export function commitLayoutCommand(
  hostIds: readonly WorkspaceSessionPartitionId[],
  command: LayoutCommand,
  context: TerminalTopologyCommitContext,
  run: LayoutCommandRun = {}
): BatchableDurableProfileStateMutation<LayoutApplyOutcome> {
  const changes = hostIds.map((hostId) => changeIn(hostId, command, context, run.live))
  const routed = changes[0]?.change.value
  // A refusal writes nothing and names no workspace, so readers reload nothing.
  if (!routed?.ok) {
    return { value: routed ?? { ok: false, code: 'workspace_not_found' }, persist: false }
  }
  let move: TerminalLeafMoveRequest | undefined
  if (command.type === 'movePaneToTab') {
    const targetTabId = routed.result.tabId
    const { workspace, tabId, leafId, expectedPtyId } = command
    const sourceId = (hostId: WorkspaceSessionPartitionId) =>
      context.getSession(hostId).unifiedTabs?.[workspace]?.find((tab) => tab.id === tabId)
        ?.entityId ?? tabId
    const sourceTabId = sourceId(hostIds[0]!)
    if (
      !targetTabId ||
      changes.some(
        ({ hostId, change }) =>
          !change.value.ok ||
          !change.session ||
          change.value.result.tabId !== targetTabId ||
          sourceId(hostId) !== sourceTabId
      )
    ) {
      return { value: { ok: false, code: 'pane_structure_changed' }, persist: false }
    }
    move = { worktreeId: workspace, sourceTabId, targetTabId, leafId, ptyId: expectedPtyId }
  }
  const effects = changes[0]!.change.effects
  // Stop first so refusal retains the pane; failed writes restore bindings for the next spawn to replace.
  if (effects?.stopPtyIds.length && run.stopBeforeWrite?.(effects.stopPtyIds) === false) {
    return { value: { ok: false, code: 'pane_already_bound' }, persist: false }
  }
  if (effects) {
    run.noteEffects?.(effects)
  }
  const changed = changes.some(
    ({ change }) => change.value.ok && (change.session !== null || change.views !== undefined)
  )
  const model = changes[0]!.change.model?.workspaces[command.workspace]
  if (changed && run.onApplied?.(routed.result, model) === false) {
    return { value: { ok: false, code: 'group_set_changed' }, persist: false }
  }
  const committed = written(
    routed,
    changes.filter(({ change }) => change.value.ok),
    context
  )
  if (command.type === 'moveTabToWorkspace' && movesWholeTab(command)) {
    const target = changes[0]!.change.model?.workspaces[command.toWorkspace]
    const panes = movedTabPanes(target, command.tabs[0]!.tabId)
    const restores = writeRekeyedProfileRecords(
      refileSshLeases(
        context.state,
        new Set(panes.map((pane) => pane.paneKey)),
        command.toWorkspace
      ),
      context
    )
    const undoTabMoved = run.onTabMoved?.(panes)
    return {
      ...committed,
      rollback: () => {
        restores.forEach((restore) => restore())
        committed.rollback?.()
        undoTabMoved?.()
      }
    }
  }
  return move ? withMovedPaneRecords(committed, move, context) : committed
}

/** Any partition refusal prevents the whole write. */
export function commitLayoutCommandsAcrossPartitions(
  batches: readonly { hostId: WorkspaceSessionPartitionId; command: LayoutCommand }[],
  context: TerminalTopologyCommitContext
): BatchableDurableProfileStateMutation<LayoutApplyOutcome> {
  const changes = batches.map(({ hostId, command }) => changeIn(hostId, command, context))
  const refused = changes.find(({ change }) => !change.value.ok)?.change.value
  const first = changes[0]?.change.value
  if (refused || !first) {
    return { value: refused ?? { ok: false, code: 'workspace_not_found' }, persist: false }
  }
  return written(first, changes, context)
}

type PartitionChange = {
  hostId: WorkspaceSessionPartitionId
  change: PaneLayoutChange<LayoutApplyOutcome>
}

function changeIn(
  hostId: WorkspaceSessionPartitionId,
  command: LayoutCommand,
  context: TerminalTopologyCommitContext,
  live?: LayoutLiveContext
): PartitionChange {
  const { heldLayouts } = context
  return {
    hostId,
    change: applyCommandToSession(
      hostId,
      context.getSession(hostId),
      command,
      heldLayouts?.of(hostId),
      live
    )
  }
}

/** Sessions and in-memory views roll back together. */
function written(
  value: LayoutApplyOutcome,
  applied: readonly PartitionChange[],
  context: TerminalTopologyCommitContext
): BatchableDurableProfileStateMutation<LayoutApplyOutcome> {
  const { heldLayouts } = context
  // View-only changes still need publication even without a durable session write.
  const viewRestores = applied.flatMap(({ hostId, change }) =>
    heldLayouts && change.views ? [heldLayouts.replace(hostId, change.views)] : []
  )
  const sessionRestores = applied.flatMap(({ hostId, change }) =>
    change.session
      ? [
          writeRestorable(
            () => context.getSession(hostId),
            (next) =>
              context.markDirty(assignWorkspaceSessionPartition(context.state, hostId, next)),
            keepFrozen(hostId, change.session, context)
          )
        ]
      : []
  )
  const writtenWorkspaces = new Map(
    applied.flatMap(({ hostId, change }) =>
      change.workspaces ? [[hostId, change.workspaces] as const] : []
    )
  )
  // A command that changed nothing (a pane's same grid again) names no workspace, so readers reload nothing.
  if (sessionRestores.length === 0 && viewRestores.length === 0) {
    return { value, persist: false }
  }
  if (sessionRestores.length === 0) {
    return {
      value,
      persist: false,
      rollback: () => viewRestores.forEach((restore) => restore()),
      writtenWorkspaces
    }
  }
  const restores = [...viewRestores, ...sessionRestores]
  return { value, rollback: () => restores.forEach((restore) => restore()), writtenWorkspaces }
}
