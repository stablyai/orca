// Local terminal counters reset on restart; unbind older stamped incarnations when a new process reuses an ID.
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

export type ReusedTerminalBinding = {
  ptyId: string
  incarnationId: string
  tabId: string
  leafId: string
}

type UnboundFields = Pick<
  WorkspaceSessionState,
  'terminalLayoutsByTabId' | 'terminalPtyIncarnationsByPaneKey' | 'tabsByWorktree'
> & {
  /** The workspaces whose rows name an unbound pane's tab. */
  workspaces: ReadonlySet<string>
}

/** Unbind other incarnations atomically with the new binding; unstamped legacy panes remain unproven. */
export function reusedTerminalIdUnbinding(
  session: WorkspaceSessionState,
  binding: ReusedTerminalBinding
): UnboundFields | null {
  const stamps = session.terminalPtyIncarnationsByPaneKey
  const storedLayouts = session.terminalLayoutsByTabId
  if (!stamps || !storedLayouts) {
    return null
  }
  let staleByTab: Map<string, string[]> | null = null
  for (const [paneKey, stamp] of Object.entries(stamps)) {
    if (stamp === undefined || stamp === binding.incarnationId) {
      continue
    }
    const sep = paneKey.lastIndexOf(':')
    if (sep <= 0) {
      continue
    }
    const tabId = paneKey.slice(0, sep)
    const leafId = paneKey.slice(sep + 1)
    if (tabId === binding.tabId && leafId === binding.leafId) {
      continue
    }
    const layout = Object.hasOwn(storedLayouts, tabId) ? storedLayouts[tabId] : undefined
    if (layout?.ptyIdsByLeafId?.[leafId] !== binding.ptyId) {
      continue
    }
    let list = staleByTab?.get(tabId)
    if (!list) {
      staleByTab ??= new Map()
      list = []
      staleByTab.set(tabId, list)
    }
    list.push(leafId)
  }
  if (!staleByTab) {
    return null
  }
  const layouts = { ...storedLayouts }
  const remainingStamps = { ...stamps }
  let rows = session.tabsByWorktree
  const workspaces = new Set<string>()
  for (const [tabId, staleLeafIds] of staleByTab) {
    const layout = layouts[tabId]!
    const staleSet = new Set(staleLeafIds)
    const stillBound: Record<string, string> = {}
    for (const [leafId, ptyId] of Object.entries(layout.ptyIdsByLeafId ?? {})) {
      if (!staleSet.has(leafId)) {
        stillBound[leafId] = ptyId
      }
    }
    layouts[tabId] = { ...layout, ptyIdsByLeafId: stillBound }
    for (const leafId of staleLeafIds) {
      delete remainingStamps[`${tabId}:${leafId}`]
    }
    // Clear tab-row aliases as well as leaf bindings to the replaced process.
    const nextRowPtyId = Object.values(stillBound)[0] ?? null
    for (const [worktreeId, tabs] of Object.entries(rows)) {
      let hasTab = false
      let needsRewrite = false
      for (const tab of tabs) {
        if (tab.id === tabId) {
          hasTab = true
          if (tab.ptyId === binding.ptyId) {
            needsRewrite = true
          }
        }
      }
      if (hasTab) {
        workspaces.add(worktreeId)
      }
      if (needsRewrite) {
        if (rows === session.tabsByWorktree) {
          rows = { ...rows }
        }
        rows[worktreeId] = tabs.map((tab) =>
          tab.id === tabId && tab.ptyId === binding.ptyId ? { ...tab, ptyId: nextRowPtyId } : tab
        )
      }
    }
  }
  return {
    terminalLayoutsByTabId: layouts,
    terminalPtyIncarnationsByPaneKey: remainingStamps,
    tabsByWorktree: rows,
    workspaces
  }
}
