import { FIRST_PANE_ID } from '../../../../shared/workspace-layout/pane-key'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

/** Indexes tracked PTYs once per projection by `(tabId, paneKey)` to avoid per-tab scans. */
export function indexPtysByTabAndPane(
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>,
  paneOfPty: (pty: RuntimePtyWorktreeRecord) => { tabId: string | null; paneKey: string | null }
): Map<string, RuntimePtyWorktreeRecord> {
  const index = new Map<string, RuntimePtyWorktreeRecord>()
  for (const pty of ptysById.values()) {
    const recorded = paneOfPty(pty)
    if (recorded.tabId && recorded.paneKey) {
      const key = `${recorded.tabId}\0${recorded.paneKey}`
      if (!index.has(key)) {
        index.set(key, pty)
      }
    }
  }
  return index
}

/** Matches a terminal tab without a snapshot PTY id via a prebuilt index or a direct fallback scan. */
export function findUnboundPtyForTab(
  parentTabId: string,
  leafId: string,
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>,
  paneOfPty: (pty: RuntimePtyWorktreeRecord) => { tabId: string | null; paneKey: string | null },
  getIndex?: () => Map<string, RuntimePtyWorktreeRecord>
): RuntimePtyWorktreeRecord | null {
  const paneKeys = new Set([`${parentTabId}:${leafId}`])
  if (leafId === `pane:${FIRST_PANE_ID}`) {
    paneKeys.add(`${parentTabId}:${FIRST_PANE_ID}`)
  }
  if (getIndex) {
    const index = getIndex()
    for (const candidatePaneKey of paneKeys) {
      const match = index.get(`${parentTabId}\0${candidatePaneKey}`)
      if (match) {
        return match
      }
    }
    return null
  }
  for (const pty of ptysById.values()) {
    const recorded = paneOfPty(pty)
    if (recorded.tabId === parentTabId && recorded.paneKey && paneKeys.has(recorded.paneKey)) {
      return pty
    }
  }
  return null
}
