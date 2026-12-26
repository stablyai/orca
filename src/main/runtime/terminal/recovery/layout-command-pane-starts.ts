// Route start/wake/restart effects through the one restored-pane starter so racing triggers share a terminal.

import type {
  LayoutEffects,
  LayoutCommand,
  LayoutCommandResult,
  LayoutStoppedPty
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { RestoredPane, StartedPty } from './restored-pane-start'
import type { MainSurfaces } from '../surface/main-surfaces-contract'
import {
  clearPaneSleeping,
  markPaneSleeping,
  type PaneStartStatuses
} from '../surface/pane-start-statuses'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { LayoutCommandRunOptions, WindowLayoutCommand } from '../layout/runtime-layout-apply'

/** Mark non-recordOnly slept panes as sleeping once sleep commits so layout streams publish sleeping and startPane wakes them. */
export function sleepLayoutCommandRun(
  command: WindowLayoutCommand,
  paneStartStatuses: PaneStartStatuses,
  onStopPtyId?: (ptyId: string) => void
): LayoutCommandRunOptions | undefined {
  if (command.type !== 'sleep' || command.recordOnly) {
    return undefined
  }
  const sleptPaneKeys = command.paneKeys ?? command.records.map((record) => record.paneKey)
  return {
    onEffects: (effects) => {
      for (const paneKey of sleptPaneKeys) {
        markPaneSleeping(paneStartStatuses, paneKey)
      }
      if (onStopPtyId) {
        for (const ptyId of effects.stopPtyIds) {
          onStopPtyId(ptyId)
        }
      }
    }
  }
}

/** Main's restored-pane starter: the pane's terminal, or null once main no longer holds it. */
export type LayoutPaneStart = (pane: RestoredPane) => Promise<StartedPty | null>

const STARTING_COMMANDS: ReadonlySet<LayoutCommand['type']> = new Set([
  'startPane',
  'wake',
  'restartPane'
])

/** Whether main runs this command's effects; a create or split starts through its own path. */
export function startsPanes(command: Pick<LayoutCommand, 'type'>): boolean {
  return STARTING_COMMANDS.has(command.type)
}

/** Stop replacements before layout writes; log failures and retain the old binding without starting another terminal. */
export function stopReplacedTerminals(
  ptyIds: readonly string[],
  stop: (ptyId: string) => boolean
): boolean {
  const unstopped = ptyIds.filter((ptyId) => !stop(ptyId))
  if (unstopped.length > 0) {
    console.warn('[layout] a restart could not stop its terminal; nothing started', unstopped)
    return false
  }
  return true
}

export type OrphanPtyStopHost = {
  mainSurfaces: Pick<MainSurfaces, 'started'>
  ptysById: ReadonlyMap<
    string,
    Pick<RuntimePtyWorktreeRecord, 'connected' | 'worktreeId' | 'incarnationId'>
  >
  ptyController: { kill(ptyId: string): boolean } | null
  getLeavesForPty(ptyId: string): readonly unknown[]
  forgetRestoredPaneStart?(ptyId: string): void
  isPtyStopRequested(ptyId: string): boolean
  markPtyStopRequested(ptyId: string): void
  clearPtyStopRequest(ptyId: string): void
}

export type OrphanPtyStopTarget = {
  ptyId: string
  worktreeId: string
  incarnationId?: string | null
  requireExactIncarnation?: boolean
}

/** Stop one live, unowned PTY matching workspace and incarnation at most once; clear the mark if dispatch fails. */
export function stopUnownedPtyOnce(host: OrphanPtyStopHost, target: OrphanPtyStopTarget): boolean {
  const { ptyId } = target
  const pty = host.ptysById.get(ptyId)
  if (!pty?.connected || !worktreeIdsEqual(pty.worktreeId, target.worktreeId)) {
    return false
  }
  const incarnationMatches = target.requireExactIncarnation
    ? (pty.incarnationId ?? null) === (target.incarnationId ?? null)
    : target.incarnationId == null || pty.incarnationId === target.incarnationId
  if (!incarnationMatches) {
    return false
  }
  const surfaces = host.mainSurfaces.started
  if (surfaces ? surfaces.findPaneForPty(ptyId) !== null : host.getLeavesForPty(ptyId).length > 0) {
    return false
  }
  if (host.isPtyStopRequested(ptyId)) {
    return false
  }
  host.forgetRestoredPaneStart?.(ptyId)
  host.markPtyStopRequested(ptyId)
  const dispatched = host.ptyController?.kill(ptyId) === true
  if (!dispatched) {
    host.clearPtyStopRequest(ptyId)
  }
  return dispatched
}

/** Stop live PTYs dropped by a window's user closeTabs or closePane when main bound them before the window learned their id. */
export function withClosedTabPtyCleanup(
  host: OrphanPtyStopHost,
  command: WindowLayoutCommand,
  run:
    | Pick<LayoutCommandRunOptions, 'admit' | 'visibility' | 'onApplied' | 'onEffects' | 'durable'>
    | undefined
):
  | Pick<LayoutCommandRunOptions, 'admit' | 'visibility' | 'onApplied' | 'onEffects' | 'durable'>
  | undefined {
  if (
    command.type !== 'closePane' &&
    (command.type !== 'closeTabs' || command.recordClose !== 'user')
  ) {
    return run
  }
  const previous = run?.onEffects
  return {
    ...run,
    onEffects: (effects: LayoutEffects, result: LayoutCommandResult) => {
      previous?.(effects, result)
      const targets: readonly LayoutStoppedPty[] =
        effects.stoppedPtys ??
        effects.stopPtyIds.map((ptyId) => ({ ptyId, worktreeId: command.workspace }))
      for (const target of targets) {
        stopUnownedPtyOnce(host, target)
      }
    }
  }
}

/** Start written panes through the failure-reporting starter; retain wake records in pane-owned form so host crashes can resume again. */
export function runLayoutPaneStarts(
  command: Pick<LayoutCommand, 'type' | 'workspace'> & { paneKey?: string },
  effects: LayoutEffects,
  start: LayoutPaneStart,
  paneStartStatuses?: PaneStartStatuses
): void {
  if (effects.heldPaneStart || !startsPanes(command)) {
    return
  }
  if (command.type === 'startPane' && effects.startPaneKeys.length === 0 && command.paneKey) {
    // startPane judged the pane live or its start consumed: drop stale sleeping so views stop retrying.
    clearPaneSleeping(paneStartStatuses, command.paneKey)
    return
  }
  for (const paneKey of effects.startPaneKeys) {
    const parsed = parsePaneKey(paneKey)
    if (!parsed) {
      continue
    }
    const pane = { worktreeId: command.workspace, tabId: parsed.tabId, leafId: parsed.leafId }
    // The starter shows a failed start on the pane.
    void start(pane).catch(() => {})
  }
}
