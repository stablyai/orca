import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  readLiveTabLabel,
  readLiveTerminalTabTitle
} from '@/store/keyed-subscriptions/live-tab-title-store'
import { ownWorkspaceEntries } from '../ownership/own-workspace-entries'
import type { PersistedUnifiedTabSessionData } from './workspace-session-unified-tabs'

/** `shownTitles` saves titles as the tab bar shows them; display-only changes never reach the store rows. */
export type SavedTitleOptions = { shownTitles?: boolean }

export function withShownTerminalTitles(
  tabs: Record<string, TerminalTab[]>,
  options: SavedTitleOptions | undefined
): Record<string, TerminalTab[]> {
  if (!options?.shownTitles) {
    return tabs
  }
  const shown = { ...tabs }
  for (const [worktreeId, rows] of ownWorkspaceEntries(tabs)) {
    shown[worktreeId] = rows.map((tab) => ({
      ...tab,
      title: readLiveTerminalTabTitle(tab.id, tab.title)
    }))
  }
  return shown
}

export function withShownTabLabels(
  data: PersistedUnifiedTabSessionData,
  options: SavedTitleOptions | undefined
): PersistedUnifiedTabSessionData {
  if (!options?.shownTitles || !data.unifiedTabs) {
    return data
  }
  const shown = { ...data.unifiedTabs }
  for (const [worktreeId, rows] of ownWorkspaceEntries(data.unifiedTabs)) {
    shown[worktreeId] = rows.map((tab) => ({ ...tab, label: readLiveTabLabel(tab.id, tab.label) }))
  }
  return { ...data, unifiedTabs: shown }
}
