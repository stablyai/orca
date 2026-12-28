import { createHash } from 'node:crypto'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { PLUGIN_WORKSPACE_TAB_KINDS } from '#shared/plugins/workers/plugin-host-api-workspace-context'
import {
  PLUGIN_TAB_ID_MAX_LENGTH,
  PLUGIN_WORKSPACE_LABEL_MAX_LENGTH,
  PLUGIN_WORKSPACE_TAB_LIMIT
} from '#shared/plugins/workers/plugin-host-api-workspace-context'
import type { RuntimeMobileSessionSnapshotTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabGroup } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { editorTabFile } from '#shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { sessionTabsListNoRow } from '#shared/workspace-layout/published-layout/session-tabs-rowless-tabs'
import { collectTabGroupLayoutGroupIds } from '#shared/workspace-layout/tab-groups/tab-group-moves'
import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import { fileBaseName } from '../../../runtime/files/file-paths'
import { orderMobileSessionTabsByGroups } from '../../../runtime/session-lifecycle/projection/mobile-session-tab-merge'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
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
  /** The chat's Orca session id (the published record id), never a provider's session id. */
  orcaSessionId?: string
}

/** The tab list a runtime publishes for a workspace, local or a paired server's last copy. */
export type PluginTabSnapshotSource = {
  tabs: readonly RuntimeMobileSessionSnapshotTab[]
  tabGroups?: readonly RuntimeMobileSessionTabGroup[]
  tabGroupLayout?: TabGroupLayoutNode | null
}

export type PluginWorkspaceTabInputs = {
  /** The host the context was resolved on; `runtime:<envId>` for a paired server. */
  hostId: string | null | undefined
  localSnapshot(worktreeId: string): PluginTabSnapshotSource | undefined
  remoteSnapshot(environmentId: string, worktreeId: string): PluginTabSnapshotSource | undefined
  remotePublishedLayout?(
    environmentId: string,
    worktreeId: string
  ): PublishedWorkspaceLayout | undefined
}

const SNAPSHOT_KIND: Record<RuntimeMobileSessionSnapshotTab['type'], PluginWorkspaceTabKind> = {
  terminal: 'terminal',
  'agent-session': 'chat',
  file: 'editor',
  markdown: 'editor',
  browser: 'browser'
}

/** Snapshot tabs in the strip's order: preserved chat rows sit at the snapshot's end but are
 *  placed by their group's tab order, and a split terminal's panes stay consecutive. */
export function pluginTabRowsFromSnapshot(source: PluginTabSnapshotSource): PluginTabRow[] {
  return orderMobileSessionTabsByGroups(
    source.tabs,
    source.tabGroups ?? [],
    source.tabGroupLayout
  ).flatMap((tab): PluginTabRow[] => {
    const kind = SNAPSHOT_KIND[tab.type]
    // A row of a kind this host does not know (a newer paired server) is left out.
    if (!kind) {
      return []
    }
    if (tab.type === 'terminal') {
      return [
        {
          id: tab.id,
          kind,
          title: tab.customTitle?.trim() || tab.title,
          paneKey: `${tab.parentTabId}:${tab.leafId}`
        }
      ]
    }
    return [
      {
        id: tab.id,
        kind,
        title: tab.title,
        ...(tab.type === 'agent-session' ? { orcaSessionId: tab.sessionId } : {})
      }
    ]
  })
}

function publishedTabRows(tab: PublishedTab, layout: PublishedWorkspaceLayout): PluginTabRow[] {
  if (tab.kind === 'terminal') {
    const panes = tab.terminal?.panes ?? []
    const fallbackTitle =
      tab.customTitle?.trim() ||
      tab.quickCommandLabel?.trim() ||
      tab.generatedTitle?.trim() ||
      tab.terminal?.defaultTitle?.trim() ||
      'Terminal'
    if (panes.length === 0) {
      return [{ id: tab.id, kind: 'terminal', title: fallbackTitle }]
    }
    return panes.map((pane) => ({
      id: `${tab.id}::${pane.leafId}`,
      kind: 'terminal',
      title:
        tab.customTitle?.trim() ||
        pane.title?.trim() ||
        tab.quickCommandLabel?.trim() ||
        tab.generatedTitle?.trim() ||
        pane.liveTitle?.trim() ||
        tab.terminal?.defaultTitle?.trim() ||
        'Terminal'
    }))
  }
  if (tab.kind === 'agent-session') {
    return [
      {
        id: tab.id,
        kind: 'chat',
        title:
          tab.customTitle?.trim() ||
          tab.aiVaultTitle?.title?.trim() ||
          tab.generatedTitle?.trim() ||
          '',
        orcaSessionId: tab.entityId
      }
    ]
  }
  if (tab.kind === 'browser') {
    const label = layout.browserTabs.find((entry) => entry.id === tab.entityId)?.label?.trim()
    return [{ id: tab.id, kind: 'browser', title: tab.customTitle?.trim() || label || '' }]
  }
  // Views session sync lists no row for stay out, as they do for a local workspace.
  if (tab.kind === 'simulator' || tab.kind === 'room' || sessionTabsListNoRow(tab, layout)) {
    return []
  }
  const file = tab.editorView?.file ?? editorTabFile(layout, tab.entityId)
  const filePath = file?.relativePath || file?.filePath
  // Always the file name, as for a local workspace: a custom title could spell out a path.
  return [{ id: tab.id, kind: 'editor', title: filePath ? fileBaseName(filePath) : '' }]
}

/** A `layout.remoteClient.v1` paired server's published layout in desktop strip order (no pane keys). */
export function pluginTabRowsFromPublishedLayout(layout: PublishedWorkspaceLayout): PluginTabRow[] {
  const tabsById = new Map(layout.tabs.map((tab) => [tab.id, tab]))
  const groupRank = [...collectTabGroupLayoutGroupIds(layout.groupLayout)]
  const rankOf = (groupId: string): number => {
    const idx = groupRank.indexOf(groupId)
    return idx === -1 ? Number.POSITIVE_INFINITY : idx
  }
  const orderedGroups = layout.groups.toSorted((a, b) => {
    const ra = rankOf(a.id)
    const rb = rankOf(b.id)
    return ra === rb ? 0 : ra < rb ? -1 : 1
  })
  const seen = new Set<string>()
  const orderedTabs: PublishedTab[] = []
  for (const group of orderedGroups) {
    for (const tabId of group.tabIds) {
      if (seen.has(tabId)) {
        continue
      }
      const tab = tabsById.get(tabId)
      if (tab) {
        seen.add(tabId)
        orderedTabs.push(tab)
      }
    }
  }
  for (const tab of layout.tabs) {
    if (!seen.has(tab.id)) {
      seen.add(tab.id)
      orderedTabs.push(tab)
    }
  }
  return orderedTabs.flatMap((tab) => publishedTabRows(tab, layout))
}

/** The workspace's tab rows from the tab list this host already holds, or undefined when none has
 *  arrived. Reads only keyed copies: it never refreshes PTYs or calls a host. A paired server's
 *  rows carry no pane keys, so they never join this machine's terminals. */
export function readPluginWorkspaceTabRows(
  worktreeId: string,
  inputs: PluginWorkspaceTabInputs
): PluginTabRow[] | undefined {
  const host = parseExecutionHostId(inputs.hostId)
  if (host?.kind !== 'runtime') {
    const local = inputs.localSnapshot(worktreeId)
    return local ? pluginTabRowsFromSnapshot(local) : undefined
  }
  const published = inputs.remotePublishedLayout?.(host.environmentId, worktreeId)
  if (published) {
    return pluginTabRowsFromPublishedLayout(published)
  }
  const remote = inputs.remoteSnapshot(host.environmentId, worktreeId)
  return remote
    ? pluginTabRowsFromSnapshot(remote).map(({ paneKey: _paneKey, ...row }) => row)
    : undefined
}

function terminalIdForRow(terminals: readonly TerminalMatch[], row: PluginTabRow): string | null {
  if (!row.paneKey) {
    return null
  }
  const direct = terminals.find((terminal) => terminal.paneKey === row.paneKey)
  const claimants = terminals.filter((terminal) => terminal.recordedPaneKey === row.paneKey)
  return direct?.id ?? (claimants.length === 1 ? claimants[0].id : null)
}

// A browser tab with no page title is named by its URL, and a page title can embed one, so a URL
// anywhere in the title clears it: frames must not learn it. Scan `://` linearly so long titles
// without a URL never backtrack quadratically.
const OPAQUE_URL_SCHEME =
  /\b(?:(?:about|data|blob|javascript|view-source|mailto|file):|(?:callto|fax|magnet|mms|sips?|sms|tel|urn|xmpp):\S)/i

function isSchemeChar(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 43 ||
    code === 45 ||
    code === 46
  )
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function containsUrlScheme(title: string): boolean {
  if (OPAQUE_URL_SCHEME.test(title)) {
    return true
  }
  for (let from = 0; ;) {
    const idx = title.indexOf('://', from)
    if (idx === -1) {
      return false
    }
    let start = idx
    let hasLetter = false
    while (start > 0 && isSchemeChar(title.charCodeAt(start - 1))) {
      start -= 1
      if (isAsciiLetter(title.charCodeAt(start))) {
        hasLetter = true
      }
    }
    if (start < idx && hasLetter) {
      return true
    }
    from = idx + 3
  }
}

// Editor ids embed the file path, raw or percent-encoded, so every one is hashed.
function publicTabId(row: PluginTabRow): string {
  return row.kind === 'editor'
    ? `editor:${createHash('sha256').update(row.id).digest('hex').slice(0, 16)}`
    : row.id
}

function publicTabTitle(row: PluginTabRow): string {
  const title = typeof row.title === 'string' ? row.title.trim() : ''
  return containsUrlScheme(title)
    ? ''
    : sliceAtCodeUnitLimit(title, PLUGIN_WORKSPACE_LABEL_MAX_LENGTH)
}

/** The public `tabs` of a workspace context; `terminals` are the ones the context lists. An
 *  editor tab gets a stable hashed id and its file name, a URL title is empty, and any other title
 *  stays as the user, page or program set it. */
export function projectPluginWorkspaceTabs(
  rows: readonly PluginTabRow[],
  terminals: readonly TerminalMatch[]
) {
  return rows
    .filter((row) => typeof row.id === 'string' && row.id.length > 0)
    .map((row) => ({ row, id: publicTabId(row) }))
    .filter(({ id }) => id.length <= PLUGIN_TAB_ID_MAX_LENGTH)
    .slice(0, PLUGIN_WORKSPACE_TAB_LIMIT)
    .map(({ row, id }) => ({
      id,
      kind: row.kind,
      title: publicTabTitle(row),
      terminalId: terminalIdForRow(terminals, row),
      orcaSessionId:
        typeof row.orcaSessionId === 'string' && isOrcaSessionId(row.orcaSessionId)
          ? row.orcaSessionId
          : null
    }))
}
