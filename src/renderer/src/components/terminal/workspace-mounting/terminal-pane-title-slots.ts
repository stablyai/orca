import {
  capturedPanesByTabId,
  getParkedTerminalWatcherPaneIdsByPtyId
} from '@/components/terminal-pane/parking/output-watchers/terminal-parked-watcher-registry'

export function parkedPaneTitleSlots(
  tabId: string,
  worktreeId: string,
  ptyIds: Record<string, string> = {}
) {
  const capture = capturedPanesByTabId.get(tabId)
  const slots = new Map<string, number>()
  if (capture && capture.worktreeId !== worktreeId) {
    return slots
  }
  for (const pane of capture?.panes ?? []) {
    slots.set(pane.leafId, pane.paneId)
  }
  const watchers = getParkedTerminalWatcherPaneIdsByPtyId(tabId)
  for (const [leafId, ptyId] of Object.entries(ptyIds)) {
    const slot = watchers.get(ptyId)
    if (slot !== undefined) {
      slots.set(leafId, slot)
    }
  }
  return slots
}
