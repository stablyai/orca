// Route start/wake/restart effects through the one restored-pane starter so racing triggers share a terminal.

import type {
  LayoutEffects,
  LayoutCommand
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { RestoredPane, StartedPty } from './restored-pane-start'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { startedMainTerminalSurfaces } from '../surface/main-terminal-surfaces'
import { markPaneSleeping, type PaneStartStatuses } from '../surface/pane-start-statuses'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { LayoutCommandRunOptions, WindowLayoutCommand } from '../layout/runtime-layout-apply'

/** Mark non-recordOnly slept panes as sleeping once sleep commits so layout streams publish sleeping and startPane wakes them. */
export function sleepLayoutCommandRun(
  command: WindowLayoutCommand,
  paneStartStatuses: PaneStartStatuses | null
): LayoutCommandRunOptions | undefined {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN || command.type !== 'sleep' || command.recordOnly) {
    return undefined
  }
  const sleptPaneKeys = command.paneKeys ?? command.records.map((record) => record.paneKey)
  return {
    onEffects: () => {
      for (const paneKey of sleptPaneKeys) {
        markPaneSleeping(paneStartStatuses, paneKey)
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

type ClosedTabPtyCleanupHost = {
  owner: WeakKey
  ptysById: ReadonlyMap<string, Pick<RuntimePtyWorktreeRecord, 'connected'>>
  ptyController: { kill(ptyId: string): boolean } | null
  getLeavesForPty(ptyId: string): readonly unknown[]
  forgetRestoredPaneStart(ptyId: string): void
}

/** Stop live PTYs dropped by a window's user closeTabs when main bound them before the window learned their id. */
export function withClosedTabPtyCleanup(
  host: ClosedTabPtyCleanupHost,
  command: WindowLayoutCommand,
  run:
    | Pick<LayoutCommandRunOptions, 'admit' | 'visibility' | 'onApplied' | 'onEffects' | 'durable'>
    | undefined
):
  | Pick<LayoutCommandRunOptions, 'admit' | 'visibility' | 'onApplied' | 'onEffects' | 'durable'>
  | undefined {
  if (
    !ORCA_LAYOUT_OWNER_IS_MAIN ||
    command.type !== 'closeTabs' ||
    command.recordClose !== 'user'
  ) {
    return run
  }
  const previous = run?.onEffects
  return {
    ...run,
    onEffects: (effects: LayoutEffects) => {
      previous?.(effects)
      const surfaces = startedMainTerminalSurfaces(host.owner)
      for (const ptyId of new Set(effects.stopPtyIds)) {
        if (
          (surfaces
            ? surfaces.findPaneForPty(ptyId) !== null
            : host.getLeavesForPty(ptyId).length > 0) ||
          host.ptysById.get(ptyId)?.connected !== true
        ) {
          continue
        }
        host.forgetRestoredPaneStart(ptyId)
        host.ptyController?.kill(ptyId)
      }
    }
  }
}

/** Start written panes through the failure-reporting starter; retain wake records in pane-owned form so host crashes can resume again. */
export function runLayoutPaneStarts(
  command: Pick<LayoutCommand, 'type' | 'workspace'>,
  effects: LayoutEffects,
  start: LayoutPaneStart
): void {
  if (!startsPanes(command)) {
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
