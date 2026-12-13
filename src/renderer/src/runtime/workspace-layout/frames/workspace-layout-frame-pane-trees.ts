// Compare frame pane trees against current store: local held commands can lag subsequent frame drawings; only still-held tabs wait.

import type { AppState } from '@/store/types'
import { recordDraft } from '@/store/record-transitions/keyed-record-transitions'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import { sameJson } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import { isTabPaneTreeHeld } from '../intents/layout-owner-pane-tree-holds'

type TerminalLayouts = AppState['terminalLayoutsByTabId']

/** `layouts` with the frames' trees of `keys`, and the workspaces a held tab still keeps waiting. */
export function terminalLayoutsWithFramePaneTrees(
  layouts: TerminalLayouts,
  cache: WorkspaceLayoutCache,
  keys: Iterable<string>,
  drawn: (key: string) => boolean
): { layouts: TerminalLayouts; waiting: Set<string> } {
  const next = recordDraft(layouts)
  const waiting = new Set<string>()
  for (const key of keys) {
    const layout = cache[key]
    if (!layout || !drawn(key)) {
      continue
    }
    for (const tab of layout.tabs) {
      const root = tab.terminal?.root
      const current = root ? next.get(tab.entityId) : undefined
      if (!root || !current) {
        continue
      }
      if (isTabPaneTreeHeld(tab.entityId)) {
        waiting.add(key)
      } else if (!sameJson(current.root, root)) {
        next.set(tab.entityId, { ...current, root })
      }
    }
  }
  return { layouts: next.finish(), waiting }
}
