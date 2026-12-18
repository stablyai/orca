import type { AppState } from '../../../store/types'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import '../../../components/terminal-pane/layout/terminal-layout-leaf-traversal'
import { collectLayoutLeafIdsInOrder } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { getIndexedRepoMap } from '../../../store/repos/repository-catalog-index'
import { getIndexedWorktreeMap } from '../../../store/slices/worktrees/listing/worktree-catalog-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceStatusConnectionId } from '../../workspace/ownership/folder-workspace-connection'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

/** Resolve pane liveness, title and owner to reject torn-down tabs or events from retired SSH connections. */
export function resolvePaneKey(
  store: AppState,
  paneKey: string
): {
  exists: boolean
  title: string | undefined
  identityTitle: string | undefined
  repoConnectionId: string | null
  repoConnectionResolved: boolean
  owningWorktreeId: string | undefined
  titleUsesTabTitle: boolean
  /** The tab record's own title, which is the slot the hook-driven tab write actually overwrites. */
  tabTitle: string | undefined
  launchAgent: TuiAgent | undefined
} {
  const parsed = parsePaneKey(paneKey)
  if (!parsed) {
    return {
      exists: false,
      title: undefined,
      identityTitle: undefined,
      repoConnectionId: null,
      repoConnectionResolved: false,
      owningWorktreeId: undefined,
      titleUsesTabTitle: false,
      tabTitle: undefined,
      launchAgent: undefined
    }
  }
  const { tabId, leafId } = parsed
  const layout = store.terminalLayoutsByTabId?.[tabId]
  let exists = false
  let tabTitle: string | undefined
  let unifiedTabLabel: string | undefined
  let owningWorktreeId: string | undefined
  let launchAgent: TuiAgent | undefined
  for (const [worktreeId, tabs] of Object.entries(store.tabsByWorktree)) {
    for (const tab of tabs) {
      if (tab.id === tabId) {
        exists = true
        tabTitle = tab.title
        owningWorktreeId = worktreeId
        launchAgent = tab.launchAgent
        const visibleTab = (store.unifiedTabsByWorktree?.[worktreeId] ?? []).find(
          (entry) => entry.contentType === 'terminal' && entry.entityId === tabId
        )
        const rawVisibleLabel = visibleTab?.label?.trim()
        unifiedTabLabel =
          rawVisibleLabel && rawVisibleLabel.length > 0 ? rawVisibleLabel : undefined
        break
      }
    }
    if (exists) {
      break
    }
  }
  // Why: keep "resolved to a local repo" distinct from "not hydrated yet" so callers filter strictly post-hydration but still accept SSH snapshots during the startup ownership gap.
  let repoConnectionId: string | null = null
  let repoConnectionResolved = false
  const scope = owningWorktreeId === undefined ? null : parseWorkspaceKey(owningWorktreeId)
  if (scope?.type === 'folder') {
    const connectionId = getFolderWorkspaceStatusConnectionId(store, scope.folderWorkspaceId)
    if (connectionId !== undefined) {
      repoConnectionId = connectionId
      repoConnectionResolved = true
    }
  } else if (owningWorktreeId !== undefined) {
    const worktree = getIndexedWorktreeMap(selectWorktreesByRepo(store)).get(owningWorktreeId)
    if (worktree) {
      const repo = getIndexedRepoMap(store.repos).get(worktree.repoId)
      repoConnectionResolved = repo !== undefined
      repoConnectionId = repo?.connectionId ?? null
    }
  }
  if (!exists) {
    return {
      exists: false,
      title: undefined,
      identityTitle: undefined,
      repoConnectionId,
      repoConnectionResolved,
      owningWorktreeId,
      titleUsesTabTitle: false,
      tabTitle: undefined,
      launchAgent: undefined
    }
  }
  // Why: an empty layout snapshot from a worktree switch (tab/PTY still live) counts as missing metadata; a non-empty layout lacking the leaf still means closed.
  const leafExists = layout?.root ? collectLayoutLeafIdsInOrder(layout.root).includes(leafId) : true
  if (!leafExists) {
    return {
      exists: false,
      title: undefined,
      identityTitle: undefined,
      repoConnectionId,
      repoConnectionResolved,
      owningWorktreeId,
      titleUsesTabTitle: false,
      tabTitle: undefined,
      launchAgent: undefined
    }
  }
  // Why: inactive worktrees can have a durable tab and live PTY while the layout is unmounted; hook state must still land there.
  const rawPaneTitle = layout?.titlesByLeafId?.[leafId]
  // Why: treat empty-string paneTitle as "no title" so the tab-level fallback fires; nullish-coalescing on '' would short-circuit and erase cached terminalTitle.
  const paneTitle = rawPaneTitle && rawPaneTitle.length > 0 ? rawPaneTitle : undefined
  return {
    exists,
    title: paneTitle ?? tabTitle,
    // Why: some agents (OpenClaude) keep the terminal title generic while the tab label carries the agent identity; use only the non-custom label for attribution.
    identityTitle: paneTitle ?? unifiedTabLabel ?? tabTitle,
    repoConnectionId,
    repoConnectionResolved,
    owningWorktreeId,
    titleUsesTabTitle: paneTitle === undefined,
    tabTitle,
    launchAgent
  }
}
