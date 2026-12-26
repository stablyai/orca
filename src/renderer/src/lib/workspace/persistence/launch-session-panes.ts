import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { ownWorkspaceValues } from '../ownership/own-workspace-entries'

// Leaf ids are UUIDs, so a pane created after launch never collides with a key kept here.
const launchSessionPaneKeys = new Set<string>()

/** Note every terminal pane the launch's saved session restores, by `${tabId}:${leafId}`. */
export function noteLaunchSessionPanes(session: WorkspaceSessionState): void {
  for (const tab of ownWorkspaceValues(session.tabsByWorktree ?? {}).flat()) {
    for (const leafId of collectLeafIds(session.terminalLayoutsByTabId?.[tab.id]?.root)) {
      launchSessionPaneKeys.add(`${tab.id}:${leafId}`)
    }
  }
}

/** Whether this pane came from the launch's saved session, so starting it is a restore. */
export function isLaunchSessionPane(paneKey: string): boolean {
  return launchSessionPaneKeys.has(paneKey)
}
