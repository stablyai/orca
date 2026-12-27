import { randomUUID } from 'node:crypto'
import type {
  TabGroup,
  TabGroupLayoutNode
} from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

/** Each group once, under an id that is free on the host: a group is only a place for its tabs. */
export function withFreeGroupIds(
  session: WorkspaceSessionState,
  worktreeId: string,
  isFree: (groupId: string) => boolean
): WorkspaceSessionState {
  const sent = session.tabGroups?.[worktreeId] ?? []
  const groups = oncePerId(sent)
  const newIds = new Map(groups.filter(({ id }) => !isFree(id)).map(({ id }) => [id, randomUUID()]))
  if (newIds.size === 0 && groups.length === sent.length) {
    return session
  }
  const idOf = (groupId: string): string => newIds.get(groupId) ?? groupId
  const inLayout = (node: TabGroupLayoutNode): TabGroupLayoutNode =>
    node.type === 'leaf'
      ? { ...node, groupId: idOf(node.groupId) }
      : { ...node, first: inLayout(node.first), second: inLayout(node.second) }
  return {
    ...session,
    tabGroups: { [worktreeId]: groups.map((group) => ({ ...group, id: idOf(group.id) })) },
    unifiedTabs: mapValues(session.unifiedTabs, (tabs) =>
      tabs.map((tab) => ({ ...tab, groupId: idOf(tab.groupId) }))
    ),
    tabGroupLayouts: mapValues(session.tabGroupLayouts, inLayout),
    activeGroupIdByWorktree: mapValues(session.activeGroupIdByWorktree, idOf)
  }
}

function oncePerId(groups: readonly TabGroup[]): TabGroup[] {
  const byId = new Map<string, TabGroup>()
  for (const group of groups) {
    const first = byId.get(group.id)
    byId.set(
      group.id,
      first ? { ...first, tabOrder: [...new Set([...first.tabOrder, ...group.tabOrder])] } : group
    )
  }
  return [...byId.values()]
}

function mapValues<T>(
  record: Record<string, T> | undefined,
  map: (value: T) => T
): Record<string, T> {
  return Object.fromEntries(Object.entries(record ?? {}).map(([key, value]) => [key, map(value)]))
}
