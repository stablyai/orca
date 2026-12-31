import { isExecutionHostAliasForWorktree } from '@/lib/workspace/ownership/worktree-execution-host-alias'
import { resolveIndexedFolderWorkspaceOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '@/store/types'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '#shared/worktree/types'

type TabRecords = Pick<AppState, 'unifiedTabsByWorktree' | 'tabsByWorktree'>

export function holdsAgent(
  tabs: readonly Tab[],
  terminals: readonly Pick<TerminalTab, 'id' | 'launchAgent'>[] | undefined
): boolean {
  return (
    tabs.some(({ contentType }) => contentType === 'agent-session' || contentType === 'room') ||
    terminals?.some(
      (terminal) =>
        terminal.launchAgent &&
        tabs.some((tab) => tab.contentType === 'terminal' && tab.entityId === terminal.id)
    ) === true
  )
}

/** The keys the writes may have changed, or null when only a full read can tell. */
function changedKeys(
  ...records: [next: Record<string, unknown>, previous: Record<string, unknown> | null][]
): string[] | null {
  const keys: string[] = []
  for (const [next, previous] of records) {
    const changes = previous && readRecordChanges(next, previous)
    if (!previous || changes?.kind === 'full-resync') {
      return null
    }
    keys.push(...(changes?.keys ?? []))
  }
  return keys
}

/** A workspace's own tabs; the same folder id can live on two computers. */
export function ownedTabs(tabs: readonly Tab[], worktree: Worktree, ambiguous: boolean): Tab[] {
  return tabs.filter((tab) =>
    tab.executionHostId
      ? isExecutionHostAliasForWorktree(tab.executionHostId, worktree)
      : !ambiguous
  )
}

export function isAmbiguousFolder(
  folders: AppState['folderWorkspaces'],
  worktreeId: string
): boolean {
  const scope = parseWorkspaceKey(worktreeId)
  return (
    scope?.type === 'folder' &&
    resolveIndexedFolderWorkspaceOwner(folders, scope.folderWorkspaceId).kind === 'ambiguous'
  )
}

/** Those of `homes` with tabs open and none of them an agent's; a write re-reads only what it touched. */
export function createPlainThreadHomesSelector(homes: readonly Worktree[]) {
  const homesById = Map.groupBy(homes, ({ id }) => id)
  const plain = new Set<Worktree>()
  let lastTabs: TabRecords['unifiedTabsByWorktree'] | null = null
  let lastTerminals: TabRecords['tabsByWorktree'] | null = null
  let result: readonly Worktree[] = []
  return (state: TabRecords & Pick<AppState, 'folderWorkspaces'>): readonly Worktree[] => {
    const keys = changedKeys(
      [state.unifiedTabsByWorktree, lastTabs],
      [state.tabsByWorktree, lastTerminals]
    )
    let changed = !lastTabs
    const folders = selectFolderWorkspaces(state)
    for (const id of keys ?? homesById.keys()) {
      const all = state.unifiedTabsByWorktree[id] ?? []
      for (const home of homesById.get(id) ?? []) {
        const tabs = ownedTabs(all, home, isAmbiguousFolder(folders, id))
        const isPlain = tabs.length > 0 && !holdsAgent(tabs, state.tabsByWorktree[id])
        if (isPlain !== plain.has(home)) {
          changed = true
          if (isPlain) {
            plain.add(home)
          } else {
            plain.delete(home)
          }
        }
      }
    }
    lastTabs = state.unifiedTabsByWorktree
    lastTerminals = state.tabsByWorktree
    if (changed) {
      result = homes.filter((home) => plain.has(home))
    }
    return result
  }
}
