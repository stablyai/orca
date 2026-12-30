import { paneKeyOf } from '#shared/workspace-layout/workspace-layout-model'
import { collectTerminalLayoutPaneLeafIds } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'

type SavedPanesRemovedListener = (paneKeys: readonly string[]) => void

const listeners = new Set<SavedPanesRemovedListener>()

export function onSavedPanesRemoved(listener: SavedPanesRemovedListener): void {
  listeners.add(listener)
}

/** Reports the panes that went with a removed workspace; one moved elsewhere before is not among them. */
export function noteSavedPanesRemoved(
  before: WorkspaceSessionState | undefined,
  after: WorkspaceSessionState | undefined
): void {
  const kept = after?.terminalLayoutsByTabId
  const removed = Object.entries(before?.terminalLayoutsByTabId ?? {}).flatMap(([tabId, layout]) =>
    kept?.[tabId]
      ? []
      : collectTerminalLayoutPaneLeafIds(layout).map((leafId) => paneKeyOf(tabId, leafId))
  )
  listeners.forEach((listener) => listener(removed))
}
