import type {
  RuntimeMobileSessionTabGroup,
  RuntimeMobileSessionTabsResult
} from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { MirroredAgentTab, MirroredBrowserTab, MirroredEditorTab } from '../state'
import type { RuntimeMobileSessionTerminalClientTab } from '../../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { replaceHostSessionTabIdMappings } from '../identity/tracking-mappings'
import { isWebSessionBrowserPlacementGroupReserved } from '../../browser/placement/web-session-browser-placement'
import { resolveWebSessionReorderedOrder } from '../navigation/web-session-reorder-intent'
import { mapHostRecentTabIds } from './tab-group-layout-tree'
import { pushRecentTabId, sanitizeRecentTabIds } from '../snapshots/state-equality-core'

export function buildHostToLocalTabIdMap({
  terminalSurfaces,
  terminalTabs,
  browserTabs,
  editorTabs,
  agentTabs
}: {
  terminalSurfaces: readonly RuntimeMobileSessionTerminalClientTab[]
  terminalTabs: readonly TerminalTab[]
  browserTabs: readonly MirroredBrowserTab[]
  editorTabs: readonly MirroredEditorTab[]
  agentTabs: readonly MirroredAgentTab[]
}): Map<string, string> {
  const hostToLocal = new Map<string, string>()
  const terminalIds = new Set(terminalTabs.map((tab) => tab.id))
  for (const surface of terminalSurfaces) {
    const localId = toWebTerminalSurfaceTabId(surface.parentTabId)
    if (terminalIds.has(localId)) {
      hostToLocal.set(surface.parentTabId, localId)
      hostToLocal.set(surface.id, localId)
    }
  }
  for (const entry of browserTabs) {
    hostToLocal.set(entry.hostTabId, entry.unifiedTab.id)
    hostToLocal.set(entry.unifiedTab.id, entry.unifiedTab.id)
  }
  for (const entry of editorTabs) {
    hostToLocal.set(entry.hostTabId, entry.unifiedTab.id)
  }
  for (const entry of agentTabs) {
    hostToLocal.set(entry.hostTabId, entry.unifiedTab.id)
  }
  return hostToLocal
}

export function updateHostSessionTabIdMappings(args: {
  environmentId: string
  worktreeId: string
  terminalSurfaces: readonly RuntimeMobileSessionTerminalClientTab[]
  terminalTabs: readonly TerminalTab[]
  browserTabs: readonly MirroredBrowserTab[]
  editorTabs: readonly MirroredEditorTab[]
  agentTabs: readonly MirroredAgentTab[]
  hostGroupIdByTabId: ReadonlyMap<string, string>
}): void {
  const mappings: { tabId: string; hostTabId: string; hostGroupId?: string }[] = []
  const map = (tabId: string, hostTabId: string): void => {
    mappings.push({ tabId, hostTabId, hostGroupId: args.hostGroupIdByTabId.get(hostTabId) })
  }

  const mirroredTerminalIds = new Set(args.terminalTabs.map((tab) => tab.id))
  for (const surface of args.terminalSurfaces) {
    const localId = toWebTerminalSurfaceTabId(surface.parentTabId)
    if (mirroredTerminalIds.has(localId)) {
      map(localId, surface.parentTabId)
    }
  }
  for (const entry of [...args.browserTabs, ...args.editorTabs, ...args.agentTabs]) {
    map(entry.unifiedTab.id, entry.hostTabId)
  }
  replaceHostSessionTabIdMappings(args.environmentId, args.worktreeId, mappings)
}

export function retainClientPlacedMirroredTabs(args: {
  groups: readonly TabGroup[]
  mirroredUnifiedIds: ReadonlySet<string>
  validUnifiedTabIds: ReadonlySet<string>
  clientGroupIdByLocalTabId: ReadonlyMap<string, string>
  nextActiveUnifiedTabId: string | null
}): TabGroup[] {
  return args.groups.map((group) => {
    const retainedTabOrder = group.tabOrder.filter(
      (tabId) =>
        args.validUnifiedTabIds.has(tabId) &&
        (!args.mirroredUnifiedIds.has(tabId) ||
          args.clientGroupIdByLocalTabId.get(tabId) === group.id)
    )
    const placedTabIds = [...args.clientGroupIdByLocalTabId]
      .filter(
        ([tabId, groupId]) =>
          groupId === group.id &&
          args.validUnifiedTabIds.has(tabId) &&
          !retainedTabOrder.includes(tabId)
      )
      .map(([tabId]) => tabId)
    const tabOrder = [...retainedTabOrder, ...placedTabIds]
    const activeTabId =
      args.nextActiveUnifiedTabId && tabOrder.includes(args.nextActiveUnifiedTabId)
        ? args.nextActiveUnifiedTabId
        : group.activeTabId && tabOrder.includes(group.activeTabId)
          ? group.activeTabId
          : (tabOrder[0] ?? null)
    return {
      ...group,
      tabOrder,
      activeTabId,
      recentTabIds: activeTabId
        ? pushRecentTabId(sanitizeRecentTabIds(group.recentTabIds, tabOrder), activeTabId)
        : []
    }
  })
}

/** The nearest mirrored tab before each one in its host group, so a new tab keeps the host's place. */
export function collectHostPredecessors(
  snapshot: Pick<RuntimeMobileSessionTabsResult, 'tabs' | 'tabGroups'>,
  hostToLocalTabId: ReadonlyMap<string, string>,
  knownGroupTabIds: ReadonlySet<string>,
  chatScoped: boolean
): Map<string, string> {
  const hostPredecessor = new Map<string, string>()
  for (const group of snapshot.tabGroups ?? []) {
    let previous: string | undefined
    for (const hostTabId of group.tabOrder) {
      const localTabId = hostToLocalTabId.get(hostTabId)
      if (localTabId === undefined) {
        continue
      }
      if (previous !== undefined) {
        hostPredecessor.set(localTabId, previous)
      }
      previous = localTabId
    }
  }
  // Why: a chat-scoped order hides the window's other tabs, so a chat the host appended has no
  // true predecessor in it; a full order already lists them.
  if (!chatScoped) {
    return hostPredecessor
  }
  const appended = new Set(snapshot.tabs.filter(isUnplacedHostAppend).map((tab) => tab.id))
  if (appended.size === 0) {
    return hostPredecessor
  }
  for (const group of snapshot.tabGroups ?? []) {
    // Only the unplaced run at the group's end appends; a tab the window placed after one pins it.
    for (const hostTabId of group.tabOrder.toReversed()) {
      const localTabId = hostToLocalTabId.get(hostTabId)
      if (localTabId === undefined) {
        continue
      }
      if (!appended.has(hostTabId) || knownGroupTabIds.has(localTabId)) {
        break
      }
      hostPredecessor.delete(localTabId)
    }
  }
  return hostPredecessor
}

function isUnplacedHostAppend(tab: RuntimeMobileSessionTabsResult['tabs'][number]): boolean {
  return tab.type === 'agent-session' && tab.appendToGroup === true
}

export function buildMirroredHostGroups({
  currentGroups,
  hostGroups,
  hostToLocalTabId,
  mirroredUnifiedIds,
  nextActiveUnifiedTabId,
  now,
  validUnifiedTabIds,
  environmentId,
  worktreeId,
  clientGroupIdByLocalTabId
}: {
  currentGroups: readonly TabGroup[]
  hostGroups: readonly RuntimeMobileSessionTabGroup[]
  hostToLocalTabId: ReadonlyMap<string, string>
  mirroredUnifiedIds: ReadonlySet<string>
  nextActiveUnifiedTabId: string | null
  now: number
  validUnifiedTabIds: ReadonlySet<string>
  environmentId: string
  worktreeId: string
  clientGroupIdByLocalTabId: ReadonlyMap<string, string>
}): TabGroup[] | null {
  const strippedGroups = retainClientPlacedMirroredTabs({
    groups: currentGroups,
    mirroredUnifiedIds,
    validUnifiedTabIds,
    clientGroupIdByLocalTabId,
    nextActiveUnifiedTabId
  })
  const groupsById = new Map(strippedGroups.map((group) => [group.id, group]))
  const orderedGroups: TabGroup[] = []
  const seen = new Set<string>()

  for (const hostGroup of hostGroups) {
    const existing = groupsById.get(hostGroup.id)
    const localHostOrder = hostGroup.tabOrder
      .map((tabId) => hostToLocalTabId.get(tabId))
      .filter(
        (tabId): tabId is string =>
          tabId !== undefined &&
          validUnifiedTabIds.has(tabId) &&
          !clientGroupIdByLocalTabId.has(tabId)
      )
    const localHostOrderIds = new Set(localHostOrder)
    const hostTabOrder = [
      ...(existing?.tabOrder.filter((tabId) => !localHostOrderIds.has(tabId)) ?? []),
      ...localHostOrder
    ]
    // Why: a pending client reorder wins over a stale pre-move host order until the host echoes the move (or membership changes).
    const tabOrder = resolveWebSessionReorderedOrder(
      { environmentId },
      worktreeId,
      hostGroup.id,
      hostTabOrder,
      now
    )
    if (tabOrder.length === 0) {
      continue
    }
    const activeFromHost =
      hostGroup.activeTabId !== null ? (hostToLocalTabId.get(hostGroup.activeTabId) ?? null) : null
    const activeTabId =
      nextActiveUnifiedTabId && tabOrder.includes(nextActiveUnifiedTabId)
        ? nextActiveUnifiedTabId
        : activeFromHost && tabOrder.includes(activeFromHost)
          ? activeFromHost
          : existing?.activeTabId && tabOrder.includes(existing.activeTabId)
            ? existing.activeTabId
            : (tabOrder[0] ?? null)
    orderedGroups.push({
      id: hostGroup.id,
      worktreeId,
      tabOrder,
      activeTabId,
      recentTabIds: activeTabId
        ? pushRecentTabId(
            mapHostRecentTabIds(hostGroup.recentTabIds, hostToLocalTabId, tabOrder),
            activeTabId
          )
        : []
    })
    seen.add(hostGroup.id)
  }

  for (const group of strippedGroups) {
    if (
      !seen.has(group.id) &&
      (group.tabOrder.length > 0 ||
        isWebSessionBrowserPlacementGroupReserved({ worktreeId, groupId: group.id }))
    ) {
      orderedGroups.push(group)
    }
  }

  return orderedGroups.length > 0 ? orderedGroups : null
}

export function placeUngroupedLinkedChats(
  groups: RuntimeMobileSessionTabGroup[],
  activeGroupId: string | null | undefined,
  linkedChats: ReadonlyMap<string, MirroredAgentTab>,
  alreadyGrouped: ReadonlySet<string>,
  hostGroupIdByTabId: ReadonlyMap<string, string>
) {
  const groupIds = new Set(groups.map((group) => group.id))
  const fallback = activeGroupId && groupIds.has(activeGroupId) ? activeGroupId : groups[0].id
  const additionsByGroup = new Map<string, string[]>()
  for (const { hostTabId } of linkedChats.values()) {
    if (alreadyGrouped.has(hostTabId)) {
      continue
    }
    const wanted = hostGroupIdByTabId.get(hostTabId)
    const groupId = wanted && groupIds.has(wanted) ? wanted : fallback
    const additions = additionsByGroup.get(groupId) ?? []
    additions.push(hostTabId)
    additionsByGroup.set(groupId, additions)
  }
  if (additionsByGroup.size === 0) {
    return groups
  }
  return groups.map((group) => {
    const additions = additionsByGroup.get(group.id)
    return additions ? { ...group, tabOrder: [...group.tabOrder, ...additions] } : group
  })
}
