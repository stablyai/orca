import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { layoutContainsLeafId } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'

// Keyed by durable leaf id so per-pane zoom survives TerminalPane remounts (hidden-tab parking).
const fontSizeByLeafId = new Map<string, number>()

export function getTerminalFontSizeOverride(leafId: string): number | undefined {
  return fontSizeByLeafId.get(leafId)
}

export function setTerminalFontSizeOverride(leafId: string, fontSize: number): void {
  fontSizeByLeafId.set(leafId, fontSize)
}

export function clearTerminalFontSizeOverride(leafId: string): void {
  fontSizeByLeafId.delete(leafId)
}

/** For closed tabs with no mounted pane to clear it; a leaf another tab still holds keeps its zoom. */
export function clearClosedTabFontSizeOverrides(
  layoutsByTabId: Readonly<Record<string, TerminalLayoutSnapshot>> | undefined,
  closedTabIds: ReadonlySet<string>
): void {
  if (fontSizeByLeafId.size === 0) {
    return
  }
  const layouts = Object.entries(layoutsByTabId ?? {})
  for (const leafId of fontSizeByLeafId.keys()) {
    const holders = layouts.filter(([, layout]) => layoutHoldsLeaf(layout, leafId))
    if (holders.length > 0 && holders.every(([tabId]) => closedTabIds.has(tabId))) {
      fontSizeByLeafId.delete(leafId)
    }
  }
}

function layoutHoldsLeaf(layout: TerminalLayoutSnapshot, leafId: string): boolean {
  return (
    layoutContainsLeafId(layout.root, leafId) ||
    layout.activeLeafId === leafId ||
    Object.hasOwn(layout.ptyIdsByLeafId ?? {}, leafId)
  )
}
