import { useEffect } from 'react'
import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { collectLayoutLeafIdsInOrder } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'

/** Sync owner-published pane titles while retaining pending local renames until host echo. */
export function hostPaneTitleUpdates(args: {
  layout: TerminalLayoutSnapshot
  panes: readonly { id: number; leafId: string }[]
  shownTitles: Readonly<Record<number, string>>
}): Map<number, string | null> {
  const updates = new Map<number, string | null>()
  // Main publishes every layout; otherwise local tabs are the window's own.
  const hostLeafIds = new Set(collectLayoutLeafIdsInOrder(args.layout.root))
  for (const pane of args.panes) {
    if (!hostLeafIds.has(pane.leafId)) {
      continue
    }
    const hostTitle = args.layout.titlesByLeafId?.[pane.leafId]?.trim() || null
    if ((args.shownTitles[pane.id] ?? null) !== hostTitle) {
      updates.set(pane.id, hostTitle)
    }
  }
  return updates
}

/** Open panes follow pane names the host publishes, not only the ones they opened with. */
export function useHostPaneTitleSync({
  paneHost,
  titles,
  savedTab,
  mount
}: Pick<TerminalPaneGroups, 'paneHost' | 'titles' | 'savedTab' | 'mount'>): void {
  const { managerRef, paneLayoutRevision } = paneHost
  const { paneTitlesRef, setPaneTitles } = titles
  const { savedLayout } = savedTab
  const { terminalManager } = mount
  useEffect(() => {
    const manager = managerRef.current
    if (!terminalManager || manager !== terminalManager) {
      return
    }
    const updates = hostPaneTitleUpdates({
      layout: savedLayout,
      panes: manager.getPanes(),
      shownTitles: paneTitlesRef.current
    })
    if (updates.size === 0) {
      return
    }
    const apply = (previous: Record<number, string>): Record<number, string> => {
      const next = { ...previous }
      for (const [paneId, title] of updates) {
        if (title === null) {
          delete next[paneId]
        } else {
          next[paneId] = title
        }
      }
      return next
    }
    // The store already holds the owner's layout, so nothing is persisted or pushed back.
    paneTitlesRef.current = apply(paneTitlesRef.current)
    setPaneTitles(apply)
  }, [terminalManager, managerRef, paneLayoutRevision, paneTitlesRef, savedLayout, setPaneTitles])
}
