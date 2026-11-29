import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { AppState } from '../../types'
import { omitRecordKeys } from '../../slices/worktrees/teardown/record-key-omission'

export type DroppedTabRecordsState = Pick<
  AppState,
  'tabsByWorktree' | 'ptyIdsByTabId' | 'localOnlyScrollbackByTabId'
>

/** A tab main dropped takes its window-side binding and scrollback home with it, as a window close does. */
export function droppedTerminalTabRecordsPatch(
  state: DroppedTabRecordsState,
  builtTabs: Record<string, readonly TerminalTab[]>,
  keys: readonly string[]
): Partial<DroppedTabRecordsState> {
  const keySet = new Set(keys)
  // Still shown anywhere: a tab moved to a workspace this build does not cover keeps its records.
  const kept = new Set<string>()
  for (const [key, tabs] of Object.entries(state.tabsByWorktree)) {
    if (!keySet.has(key)) {
      tabs.forEach((tab) => kept.add(tab.id))
    }
  }
  for (const key of keys) {
    builtTabs[key]?.forEach((tab) => kept.add(tab.id))
  }
  const dropped = keys.flatMap((key) =>
    (state.tabsByWorktree[key] ?? []).flatMap((tab) => (kept.has(tab.id) ? [] : [tab.id]))
  )
  if (dropped.length === 0) {
    return {}
  }
  const patch: Partial<DroppedTabRecordsState> = {}
  const ptyIds = omitRecordKeys(state.ptyIdsByTabId, dropped)
  if (ptyIds !== state.ptyIdsByTabId) {
    patch.ptyIdsByTabId = ptyIds
  }
  const scrollback = omitRecordKeys(state.localOnlyScrollbackByTabId, dropped)
  if (scrollback !== state.localOnlyScrollbackByTabId) {
    patch.localOnlyScrollbackByTabId = scrollback
  }
  return patch
}
