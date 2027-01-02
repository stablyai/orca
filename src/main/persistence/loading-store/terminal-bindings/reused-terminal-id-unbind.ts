// Local terminal counters reset on restart; unbind older stamped incarnations when a new process reuses an ID.
import type { TerminalLayoutSnapshot } from '#shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'

type ReusedTerminalBinding = {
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
  const staleByTab = stamps && storedLayouts && findStaleLeaves(stamps, storedLayouts, binding)
  if (!staleByTab) {
    return null
  }
  const layouts = { ...storedLayouts }
  const remainingStamps = { ...stamps }
  let rows = session.tabsByWorktree
  const workspaces = new Set<string>()
  for (const [tabId, staleLeafIds] of staleByTab) {
    const layout = withoutLeafBindings(layouts[tabId]!, staleLeafIds)
    layouts[tabId] = layout
    for (const leafId of staleLeafIds) {
      delete remainingStamps[`${tabId}:${leafId}`]
    }
    // Clear tab-row aliases as well as leaf bindings to the replaced process.
    const ptyId = Object.values(layout.ptyIdsByLeafId)[0] ?? null
    for (const [worktreeId, tabs] of Object.entries(rows)) {
      let hasAlias = false
      for (const tab of tabs) {
        if (tab.id === tabId) {
          workspaces.add(worktreeId)
          hasAlias ||= tab.ptyId === binding.ptyId
        }
      }
      if (hasAlias) {
        rows = rows === session.tabsByWorktree ? { ...rows } : rows
        rows[worktreeId] = tabs.map((tab) =>
          tab.id === tabId && tab.ptyId === binding.ptyId ? { ...tab, ptyId } : tab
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

/** The panes, by tab, that an older process with the same ID left bound; null without any. */
function findStaleLeaves(
  stamps: NonNullable<WorkspaceSessionState['terminalPtyIncarnationsByPaneKey']>,
  layouts: WorkspaceSessionState['terminalLayoutsByTabId'],
  binding: ReusedTerminalBinding
): ReadonlyMap<string, readonly string[]> | null {
  let staleByTab: Map<string, string[]> | null = null
  for (const [paneKey, stamp] of Object.entries(stamps)) {
    const sep = paneKey.lastIndexOf(':')
    if (stamp === undefined || stamp === binding.incarnationId || sep <= 0) {
      continue
    }
    const tabId = paneKey.slice(0, sep)
    const leafId = paneKey.slice(sep + 1)
    const isNewPane = tabId === binding.tabId && leafId === binding.leafId
    const layout = Object.hasOwn(layouts, tabId) ? layouts[tabId] : undefined
    if (isNewPane || layout?.ptyIdsByLeafId?.[leafId] !== binding.ptyId) {
      continue
    }
    staleByTab ??= new Map()
    const leafIds = staleByTab.get(tabId)
    if (leafIds) {
      leafIds.push(leafId)
    } else {
      staleByTab.set(tabId, [leafId])
    }
  }
  return staleByTab
}

function withoutLeafBindings(layout: TerminalLayoutSnapshot, leafIds: readonly string[]) {
  const removed = new Set(leafIds)
  const ptyIdsByLeafId: Record<string, string> = {}
  for (const [leafId, ptyId] of Object.entries(layout.ptyIdsByLeafId ?? {})) {
    if (!removed.has(leafId)) {
      ptyIdsByLeafId[leafId] = ptyId
    }
  }
  return { ...layout, ptyIdsByLeafId }
}
