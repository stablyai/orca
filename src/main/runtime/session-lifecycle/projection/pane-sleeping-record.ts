import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { findLegacyNumericSleepingRecord } from '../../../../shared/agent-session/lifecycle/resume/sleeping-record-legacy-pane-key'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  makePaneKey,
  parseLegacyNumericPaneKey
} from '../../../../shared/workspace-layout/stable-pane-id'
import { collectLeafIdsInReplayCreationOrder } from '../../../../shared/workspace-layout/terminal-topology/runtime-pane-title-leaf-id'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { collectPersistedTerminalLeafIds } from '../../terminal/surface/mobile-session-layout-projection'

const legacyRecordsByTabCache = new WeakMap<
  Readonly<Record<string, SleepingAgentSessionRecord>>,
  Map<string, Record<string, SleepingAgentSessionRecord>>
>()

function legacyRecordsForTab(
  records: Readonly<Record<string, SleepingAgentSessionRecord>>,
  tabId: string
): Record<string, SleepingAgentSessionRecord> | null {
  let byTab = legacyRecordsByTabCache.get(records)
  if (!byTab) {
    byTab = new Map()
    for (const [paneKey, candidate] of Object.entries(records)) {
      const legacy = parseLegacyNumericPaneKey(paneKey)
      if (!legacy) {
        continue
      }
      let bucket = byTab.get(legacy.tabId)
      if (!bucket) {
        bucket = {}
        byTab.set(legacy.tabId, bucket)
      }
      bucket[paneKey] = candidate
    }
    legacyRecordsByTabCache.set(records, byTab)
  }
  return byTab.get(tabId) ?? null
}

/** The pane's record and, for a numbered one, its tab's numbered keys: aliases, not other panes. */
export function findPaneSleepingRecord(
  session: WorkspaceSessionState | null | undefined,
  worktreeId: string,
  pane: { parentTabId: string; leafId: string }
): { record: SleepingAgentSessionRecord; aliases: readonly string[] } | null {
  const records = session?.sleepingAgentSessionsByPaneKey
  const record = records?.[makePaneKey(pane.parentTabId, pane.leafId)]
  if (record) {
    return worktreeIdsEqual(record.worktreeId, worktreeId) ? { record, aliases: [] } : null
  }
  if (!records) {
    return null
  }
  const layout = layoutOf(session, pane)
  const inWorkspace = (candidate: SleepingAgentSessionRecord) =>
    worktreeIdsEqual(candidate.worktreeId, worktreeId)
  // A single-leaf tab has unambiguous slot-1 ownership even on shipped window-owned builds without scanning the full map on misses.
  if (layout?.root?.type === 'leaf' && layout.root.leafId === pane.leafId) {
    const directKey = `${pane.parentTabId}:1`
    const direct = records[directKey]
    if (direct && inWorkspace(direct) && (!direct.tabId || direct.tabId === pane.parentTabId)) {
      const tabLegacyRecords = legacyRecordsForTab(records, pane.parentTabId)
      return (
        (tabLegacyRecords &&
          findLegacyNumericSleepingRecord(
            tabLegacyRecords,
            { tabId: pane.parentTabId, numericPaneId: '1' },
            inWorkspace
          )) ?? { record: direct, aliases: [directKey] }
      )
    }
  }
  // Multi-leaf numeric slots are only authoritative when main owns the layout; never guess surviving split numbers on window-owned builds.
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return null
  }
  const leafIds = collectLeafIdsInReplayCreationOrder(layout?.root)
  const slotIndex = leafIds.indexOf(pane.leafId)
  if (slotIndex !== -1) {
    const directKey = `${pane.parentTabId}:${slotIndex + 1}`
    const direct = records[directKey]
    if (direct && inWorkspace(direct) && (!direct.tabId || direct.tabId === pane.parentTabId)) {
      // Only include the leaf's own key as an alias so sibling numeric slots still reach the live-PTY check.
      return { record: direct, aliases: [directKey] }
    }
  }
  // Multi-leaf tabs require an exact slot match.
  if (collectPersistedTerminalLeafIds(layout).length > 1) {
    return null
  }
  const tabLegacyRecords = legacyRecordsForTab(records, pane.parentTabId)
  if (!tabLegacyRecords) {
    return null
  }
  const numericPaneId = slotIndex !== -1 ? String(slotIndex + 1) : undefined
  return findLegacyNumericSleepingRecord(
    tabLegacyRecords,
    { tabId: pane.parentTabId, numericPaneId },
    inWorkspace
  )
}

function layoutOf(
  session: WorkspaceSessionState | null | undefined,
  pane: { parentTabId: string }
) {
  return session?.terminalLayoutsByTabId?.[pane.parentTabId]
}
