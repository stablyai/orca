import type { AppState } from '@/store/types'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getFolderWorkspaceCardPrDisplay } from '@/components/sidebar/workspace-card/review/folder-workspace-card-pr-display'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { getAttachedWorktreesForFolderWorkspace } from '../../folder-workspaces/folder-workspace-attached-worktrees'
import type { ActivePullRequestTabState } from './active-checks-status'

let lastFolderTab: {
  inputs: readonly unknown[]
  tabState: ActivePullRequestTabState | null
} | null = null

/** The multi-repo workspace's PR as its sidebar card shows it: the worst PR across its repos. */
export function selectFolderPullRequestTabState(
  state: AppState,
  statuses: RuntimeStatuses
): ActivePullRequestTabState | null {
  const childrenByParentIdentity = selectSidebarChildrenByParentIdentity(state, statuses)
  const inputs = [
    childrenByParentIdentity,
    state.activeWorkspaceKey,
    state.activeWorktreeId,
    selectFolderWorkspaces(state),
    state.repos,
    state.hostedReviewCache,
    state.prCache,
    state.settings
  ] as const
  // The always-mounted sidebar runs this on every store write; skip the rollup when nothing it reads changed.
  if (lastFolderTab?.inputs.every((input, index) => input === inputs[index])) {
    return lastFolderTab.tabState
  }
  const { folderWorkspace } = getAttachedWorktreesForFolderWorkspace({
    activeWorkspaceKey: state.activeWorkspaceKey,
    activeWorktreeId: state.activeWorktreeId,
    folderWorkspaces: inputs[3],
    childrenByParentIdentity
  })
  const tabState = folderWorkspace
    ? getFolderPullRequestTabState({
        folderIdentity: getFolderWorkspaceHostIdentity(folderWorkspace),
        childrenByParentIdentity,
        repoMap: getIndexedRepoMap(state.repos),
        hostedReviewCache: state.hostedReviewCache,
        prCache: state.prCache,
        settings: state.settings
      })
    : null
  lastFolderTab = { inputs, tabState }
  return tabState
}

export function getFolderPullRequestTabState(
  args: Parameters<typeof getFolderWorkspaceCardPrDisplay>[0]
): ActivePullRequestTabState | null {
  const display = getFolderWorkspaceCardPrDisplay(args)
  // No provider: the card draws one generic glyph for PRs that can span providers.
  return display
    ? { state: display.state, status: display.status, checksSummary: display.checksSummary }
    : null
}
