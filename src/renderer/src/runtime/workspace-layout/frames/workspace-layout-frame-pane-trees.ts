// Compare frame pane trees against current store: local held commands can lag subsequent frame drawings; only still-held tabs wait.

import type { AppState } from '@/store/types'
import { recordDraft } from '@/store/record-transitions/keyed-record-transitions'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import { terminalLayoutsPatch } from '@/store/workspace-layout/frames/workspace-layout-frame-store-patch'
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

/** Compute the pane-tree patch for `keys` against `afterPatch` and return the remaining held workspaces. */
export function framePaneTreesPatch(
  afterPatch: Pick<AppState, 'terminalLayoutsByTabId'>,
  cache: WorkspaceLayoutCache,
  keys: Set<string>,
  drawn: (key: string) => boolean
): { patch: Partial<AppState>; waiting: Set<string> } {
  if (keys.size === 0) {
    return { patch: {}, waiting: keys }
  }
  const shownTrees = terminalLayoutsWithFramePaneTrees(
    afterPatch.terminalLayoutsByTabId,
    cache,
    keys,
    drawn
  )
  return {
    patch: terminalLayoutsPatch(afterPatch, shownTrees.layouts),
    waiting: shownTrees.waiting
  }
}
