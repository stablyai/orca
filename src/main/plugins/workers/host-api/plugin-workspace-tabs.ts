import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { PLUGIN_WORKSPACE_TAB_KINDS } from '../../../../shared/plugins/workers/plugin-host-api-workspace-context'
import {
  PLUGIN_TAB_ID_MAX_LENGTH,
  PLUGIN_WORKSPACE_LABEL_MAX_LENGTH,
  PLUGIN_WORKSPACE_TAB_LIMIT
} from '../../../../shared/plugins/workers/plugin-host-api-workspace-context'
import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabGroup } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import { collectTabGroupLayoutGroupIds } from '../../../../shared/workspace-layout/tab-groups/tab-group-moves'
import type {
  Tab,
  TabGroup,
  TabGroupLayoutNode
} from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { orderMobileSessionTabsByGroups } from '../../../runtime/session-lifecycle/projection/mobile-session-tab-merge'
import { pluginAgentSessionIdSchema } from '../../../../shared/plugins/workers/plugin-host-api-panel-methods'
import type { PluginWorkspaceTerminal } from './plugin-workspace-projection'

type TerminalMatch = Pick<PluginWorkspaceTerminal, 'id' | 'paneKey' | 'recordedPaneKey'>

export type PluginWorkspaceTabKind = (typeof PLUGIN_WORKSPACE_TAB_KINDS)[number]

/** One tab as the desktop strip draws it, before it is narrowed to the public fields. */
export type PluginTabRow = {
  id: string
  kind: PluginWorkspaceTabKind
  title: string
  /** `tabId:leafId` of a terminal pane. */
  paneKey?: string
  /** A terminal tab known only by its tab id: it names a terminal when exactly one pane has it. */
  terminalTabId?: string
  sessionId?: string
}

/** The tab list a runtime publishes for a workspace, local or a paired server's last copy. */
export type PluginTabSnapshotSource = {
  tabs: readonly RuntimeMobileSessionSnapshotTab[]
  tabGroups?: readonly RuntimeMobileSessionTabGroup[]
  tabGroupLayout?: TabGroupLayoutNode | null
}

/** The part of a stored workspace session that orders tabs. */
export type PluginTabSessionSource = {
  /** The host the desktop focuses; the focused (local) session names it. */
  activeWorkspaceExecutionHostId?: string | null
  unifiedTabs?: Record<string, Tab[]>
  tabGroups?: Record<string, TabGroup[]>
  tabGroupLayouts?: Record<string, TabGroupLayoutNode>
}

export type PluginWorkspaceTabInputs = {
  /** The execution host the desktop focuses; `runtime:<envId>` for a paired server. */
  hostId: string | null | undefined
  localSnapshot(worktreeId: string): PluginTabSnapshotSource | undefined
  remoteSnapshot(environmentId: string, worktreeId: string): PluginTabSnapshotSource | undefined
  session(hostId: string): PluginTabSessionSource | undefined
}

const SNAPSHOT_KIND: Record<RuntimeMobileSessionSnapshotTab['type'], PluginWorkspaceTabKind> = {
  terminal: 'terminal',
  'agent-session': 'chat',
  file: 'editor',
  markdown: 'editor',
  browser: 'browser'
}

const SESSION_KIND: Record<Tab['contentType'], PluginWorkspaceTabKind> = {
  terminal: 'terminal',
  'agent-session': 'chat',
  editor: 'editor',
  diff: 'editor',
  'conflict-review': 'editor',
  browser: 'browser',
  'check-details': 'other',
  'git-graph': 'other',
  simulator: 'other',
  room: 'other'
}

/** Snapshot tabs in the strip's order: preserved chat rows sit at the snapshot's end but are
 *  placed by their group's tab order, and a split terminal's panes stay consecutive. */
export function pluginTabRowsFromSnapshot(source: PluginTabSnapshotSource): PluginTabRow[] {
  return orderMobileSessionTabsByGroups(
    source.tabs,
    source.tabGroups ?? [],
    source.tabGroupLayout
  ).map((tab): PluginTabRow => {
    const kind = SNAPSHOT_KIND[tab.type] ?? 'other'
    if (tab.type === 'terminal') {
      return {
        id: tab.id,
        kind,
        title: tab.customTitle?.trim() || tab.title,
        paneKey: `${tab.parentTabId}:${tab.leafId}`
      }
    }
    return {
      id: tab.id,
      kind,
      title: tab.title,
      ...(tab.type === 'agent-session' ? { sessionId: tab.sessionId } : {})
    }
  })
}

// Unranked Infinity - Infinity is NaN.
function compareRanks(a: number, b: number): number {
  return a === b ? 0 : a < b ? -1 : 1
}

function forWorkspace<T>(record: Record<string, T> | undefined, worktreeId: string): T | undefined {
  if (!record) {
    return undefined
  }
  if (Object.hasOwn(record, worktreeId)) {
    return record[worktreeId]
  }
  // Keys may be the scoped workspace key rather than the raw id.
  const key = Object.keys(record).find((candidate) => {
    const scope = parseWorkspaceKey(candidate)
    return scope?.type === 'worktree' && scope.worktreeId === worktreeId
  })
  return key === undefined ? undefined : record[key]
}

/** Stored-session tabs in the strip's order: groups left to right, then each group's tab order. */
export function pluginTabRowsFromSession(
  session: PluginTabSessionSource,
  worktreeId: string
): PluginTabRow[] | undefined {
  const tabs = forWorkspace(session.unifiedTabs, worktreeId)
  if (!tabs) {
    return undefined
  }
  const groups = forWorkspace(session.tabGroups, worktreeId) ?? []
  const layoutRank = [
    ...collectTabGroupLayoutGroupIds(forWorkspace(session.tabGroupLayouts, worktreeId))
  ]
  const rankOf = (group: TabGroup): number => {
    const rank = layoutRank.indexOf(group.id)
    return rank === -1 ? Number.POSITIVE_INFINITY : rank
  }
  const byId = new Map(tabs.map((tab) => [tab.id, tab]))
  const ordered: Tab[] = []
  const seen = new Set<string>()
  const place = (tab: Tab | undefined): void => {
    if (tab && !seen.has(tab.id)) {
      seen.add(tab.id)
      ordered.push(tab)
    }
  }
  for (const group of groups.toSorted((a, b) => compareRanks(rankOf(a), rankOf(b)))) {
    for (const tabId of group.tabOrder) {
      place(byId.get(tabId))
    }
  }
  for (const tab of tabs) {
    place(tab)
  }
  return ordered.map((tab) => ({
    id: tab.id,
    kind: SESSION_KIND[tab.contentType] ?? 'other',
    title: tab.customLabel?.trim() || tab.label,
    ...(tab.contentType === 'terminal' ? { terminalTabId: tab.entityId } : {})
  }))
}

/** The focused workspace's tab rows from the local runtime, or a paired server's copy; undefined
 *  when no tab list is known. Reads only keyed copies: it never refreshes PTYs or calls a host. */
export function readPluginWorkspaceTabRows(
  worktreeId: string,
  inputs: PluginWorkspaceTabInputs
): PluginTabRow[] | undefined {
  const host = parseExecutionHostId(inputs.hostId)
  if (host?.kind !== 'runtime') {
    const local = inputs.localSnapshot(worktreeId)
    return local ? pluginTabRowsFromSnapshot(local) : undefined
  }
  const remote = inputs.remoteSnapshot(host.environmentId, worktreeId)
  if (remote) {
    return pluginTabRowsFromSnapshot(remote)
  }
  const session = inputs.session(host.id)
  return session ? pluginTabRowsFromSession(session, worktreeId) : undefined
}

function terminalIdForRow(terminals: readonly TerminalMatch[], row: PluginTabRow): string | null {
  if (row.paneKey) {
    const direct = terminals.find((terminal) => terminal.paneKey === row.paneKey)
    const claimants = terminals.filter((terminal) => terminal.recordedPaneKey === row.paneKey)
    return direct?.id ?? (claimants.length === 1 ? claimants[0].id : null)
  }
  if (row.terminalTabId) {
    const prefix = `${row.terminalTabId}:`
    const panes = terminals.filter((terminal) => terminal.paneKey?.startsWith(prefix))
    return panes.length === 1 ? panes[0].id : null
  }
  return null
}

/** The public `tabs` of a workspace context; `terminals` are the ones the context lists. */
export function projectPluginWorkspaceTabs(
  rows: readonly PluginTabRow[],
  terminals: readonly TerminalMatch[]
) {
  return rows
    .filter(({ id }) => id.length > 0 && id.length <= PLUGIN_TAB_ID_MAX_LENGTH)
    .slice(0, PLUGIN_WORKSPACE_TAB_LIMIT)
    .map((row) => ({
      id: row.id,
      kind: row.kind,
      title: sliceAtCodeUnitLimit(row.title.trim(), PLUGIN_WORKSPACE_LABEL_MAX_LENGTH),
      terminalId: terminalIdForRow(terminals, row),
      sessionId:
        row.sessionId && pluginAgentSessionIdSchema.safeParse(row.sessionId).success
          ? row.sessionId
          : null
    }))
}
