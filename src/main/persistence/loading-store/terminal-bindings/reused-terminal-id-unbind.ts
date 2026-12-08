// Local terminal counters reset on restart; unbind older stamped incarnations when a new process reuses an ID.
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { findIndexedOwnersByPtyId } from '../../../../shared/workspace-layout/terminal-topology/terminal-owner-index'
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
  const stamps = session.terminalPtyIncarnationsByPaneKey ?? {}
  // Only stamped panes can match; scanning stamps (O(live)) avoids walking every persisted tab layout.
  const staleByTab = ORCA_LAYOUT_OWNER_IS_MAIN
    ? collectStalePanesFromStamps(session, stamps, binding)
    : null
  if (staleByTab !== null && staleByTab.size === 0) {
    return null
  }
  let layouts = session.terminalLayoutsByTabId
  let remainingStamps = stamps
  let rows = session.tabsByWorktree
  let changed = false
  const workspaces = new Set<string>()
  const tabEntries: [
    string,
    NonNullable<WorkspaceSessionState['terminalLayoutsByTabId']>[string]
  ][] =
    staleByTab !== null
      ? [...staleByTab.keys()].flatMap((tabId) => {
          const layout = session.terminalLayoutsByTabId?.[tabId]
          return layout ? [[tabId, layout]] : []
        })
      : Object.entries(session.terminalLayoutsByTabId ?? {})
  for (const [tabId, layout] of tabEntries) {
    const stale =
      staleByTab?.get(tabId) ??
      Object.entries(layout.ptyIdsByLeafId ?? {}).flatMap(([leafId, ptyId]) => {
        const stamp = stamps[`${tabId}:${leafId}`]
        const isBindingPane = tabId === binding.tabId && leafId === binding.leafId
        return ptyId === binding.ptyId &&
          !isBindingPane &&
          stamp !== undefined &&
          stamp !== binding.incarnationId
          ? [`${tabId}:${leafId}`]
          : []
      })
    if (stale.length === 0) {
      continue
    }
    changed = true
    const stillBound = Object.fromEntries(
      Object.entries(layout.ptyIdsByLeafId ?? {}).filter(
        ([leafId]) => !stale.includes(`${tabId}:${leafId}`)
      )
    )
    layouts = { ...layouts, [tabId]: { ...layout, ptyIdsByLeafId: stillBound } }
    remainingStamps = Object.fromEntries(
      Object.entries(remainingStamps).filter(([paneKey]) => !stale.includes(paneKey))
    )
    // Clear tab-row aliases as well as leaf bindings to the replaced process.
    const named = (tab: { id: string; ptyId?: string | null }) =>
      tab.id === tabId && tab.ptyId === binding.ptyId
    rows = Object.fromEntries(
      Object.entries(rows).map(([worktreeId, tabs]) => {
        if (tabs.some((tab) => tab.id === tabId)) {
          workspaces.add(worktreeId)
        }
        return [
          worktreeId,
          tabs.some(named)
            ? tabs.map((tab) =>
                named(tab) ? { ...tab, ptyId: Object.values(stillBound)[0] ?? null } : tab
              )
            : tabs
        ]
      })
    )
  }
  return changed
    ? {
        terminalLayoutsByTabId: layouts,
        terminalPtyIncarnationsByPaneKey: remainingStamps,
        tabsByWorktree: rows,
        workspaces
      }
    : null
}

function collectStalePanesFromStamps(
  session: WorkspaceSessionState,
  stamps: Readonly<Record<string, string | undefined>>,
  binding: ReusedTerminalBinding
): Map<string, string[]> {
  const staleByTab = new Map<string, string[]>()
  const layouts = session.terminalLayoutsByTabId
  if (!layouts) {
    return staleByTab
  }
  const indexedOwners = findIndexedOwnersByPtyId(session, binding.ptyId)
  if (indexedOwners !== null) {
    for (const owner of indexedOwners) {
      const tabId = owner.tab.id
      const leafId = owner.leafId
      if (tabId === binding.tabId && leafId === binding.leafId) {
        continue
      }
      const paneKey = `${tabId}:${leafId}`
      const stamp = stamps[paneKey]
      if (stamp === undefined || stamp === binding.incarnationId) {
        continue
      }
      if (layouts[tabId]?.ptyIdsByLeafId?.[leafId] !== binding.ptyId) {
        continue
      }
      const list = staleByTab.get(tabId)
      if (list) {
        list.push(paneKey)
      } else {
        staleByTab.set(tabId, [paneKey])
      }
    }
    return staleByTab
  }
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
    if (layouts[tabId]?.ptyIdsByLeafId?.[leafId] !== binding.ptyId) {
      continue
    }
    const list = staleByTab.get(tabId)
    if (list) {
      list.push(paneKey)
    } else {
      staleByTab.set(tabId, [paneKey])
    }
  }
  return staleByTab
}
