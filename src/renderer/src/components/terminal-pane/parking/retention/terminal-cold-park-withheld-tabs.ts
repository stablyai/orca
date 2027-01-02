/** Keep panes mounted when watchers cannot cover them, flip damping pins them or typing is undelivered; return when to look again because the other wakeups are gone by then. */
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { findRegisteredTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { TERMINAL_TAB_COLD_PARK_DELAY_MS } from '@/store/terminals/parking/terminal-hidden-view-parking'
import {
  getParkVerdictUnparkPinUntilMs,
  type ParkVerdictFlipRecord
} from '../verdict/terminal-park-verdict-flip-telemetry'
import { canWatcherCoverParkedTerminalTab } from '../output-watchers/parked-terminal-tab-coverage'
import { TERMINAL_HIDDEN_WORKTREE_RETENTION_TTL_MS } from './terminal-hidden-worktree-retention'

type WithheldTerminalTabParking = {
  parkedTabIds: Set<string>
  parkRecheckDeadlineMsByTabId: Map<string, number>
}

/** Parking drops typing held through an outage. Past the retention TTL it may: no pane stays mounted for ever. */
export function undeliveredInputBlocksParking(args: {
  worktreeId: string
  tabId: string
  hiddenSinceMs: number | null
  nowMs: number
}): boolean {
  return (
    args.hiddenSinceMs !== null &&
    args.nowMs - args.hiddenSinceMs < TERMINAL_HIDDEN_WORKTREE_RETENTION_TTL_MS &&
    findRegisteredTerminalTab(args.tabId, args.worktreeId)?.tab.hasUndeliveredInput() === true
  )
}

export function withholdUnparkableTerminalTabs(args: {
  worktreeId: string
  terminalTabs: readonly TerminalTab[]
  coldParkedTabIds: ReadonlySet<string>
  hiddenSinceByTabId: ReadonlyMap<string, number>
  parkVerdictRecords: Map<string, ParkVerdictFlipRecord>
  nowMs: number
}): WithheldTerminalTabParking {
  const parkedTabIds = new Set(args.coldParkedTabIds)
  const parkRecheckDeadlineMsByTabId = new Map<string, number>()

  for (const terminalTab of args.terminalTabs) {
    if (!parkedTabIds.has(terminalTab.id)) {
      continue
    }
    const parkVerdictPinUntilMs = getParkVerdictUnparkPinUntilMs({
      records: args.parkVerdictRecords,
      tabId: terminalTab.id,
      nowMs: args.nowMs
    })
    const blockedByInput = undeliveredInputBlocksParking({
      worktreeId: args.worktreeId,
      tabId: terminalTab.id,
      hiddenSinceMs: args.hiddenSinceByTabId.get(terminalTab.id) ?? null,
      nowMs: args.nowMs
    })
    const parkRecheckAtMs =
      parkVerdictPinUntilMs ??
      (blockedByInput ? args.nowMs + TERMINAL_TAB_COLD_PARK_DELAY_MS : null)
    if (parkRecheckAtMs !== null) {
      parkRecheckDeadlineMsByTabId.set(terminalTab.id, parkRecheckAtMs)
    }
    // Uncovered parked tabs lose bells/titles/completions.
    if (
      parkRecheckAtMs !== null ||
      !canWatcherCoverParkedTerminalTab(args.worktreeId, terminalTab)
    ) {
      parkedTabIds.delete(terminalTab.id)
    }
  }

  return { parkedTabIds, parkRecheckDeadlineMsByTabId }
}
