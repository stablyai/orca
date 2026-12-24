import { captureWorktreeOperationGenerationSnapshot } from '../../workspace/ownership/worktree-operation-generation'
import {
  sourceControlTabRouteConflicts,
  sourceControlTabScope,
  type SourceControlTabState
} from '../source-control-tab-scope'
import { useAppStore } from '@/store/index'
import {
  OWNER_FIELDS,
  ACTIVE_OWNER_FIELDS
} from '@/runtime/sync-runtime-graph/catalog-owner-equality'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { useChecksPanelTerminalWorktree } from '@/components/right-sidebar/checks-panel/refresh/use-checks-panel-terminal-worktree'
import {
  buildRestoredPullRequestOpenFile,
  PULL_REQUEST_TAB_ID_SUFFIX,
  pullRequestTabId,
  pullRequestTabWorktreeId
} from '@/store/slices/editor/tabs/editor-tab-content-type'
import { openWorkspaceEditorItem } from '@/store/slices/editor/tabs/workspace-editor-item'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { getGitHubPRCacheKey } from '../../../../../shared/github/cache/github-cache-key'
import { getWorktreeGitIdentityDisplay } from '../../../../../shared/worktree/row-display/git-identity-display'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { translate } from '@/i18n/i18n'

export {
  buildRestoredPullRequestOpenFile,
  PULL_REQUEST_TAB_ID_SUFFIX,
  pullRequestTabId,
  pullRequestTabWorktreeId
}

export type PullRequestTabFocusTarget = 'checks' | 'activity' | `check:${string}`

export type OpenPullRequestTabOptions = {
  toSide?: boolean
  focus?: PullRequestTabFocusTarget
  resolveTargetGroupId?: () => string | undefined
  /** The workspace showing the tab, e.g. a folder workspace whose repo card owns this worktree. */
  placementWorkspaceId?: string
  executionHostId?: ExecutionHostId
}

export function pullRequestTabScope(
  worktreeId: string,
  state: SourceControlTabState = useAppStore.getState(),
  executionHostId?: ExecutionHostId
) {
  return selectPullRequestTabScope(state, worktreeId, executionHostId)
}

function selectPullRequestTabScope(
  state: SourceControlTabState,
  worktreeId: string,
  executionHostId?: ExecutionHostId
) {
  const scope = sourceControlTabScope(state, worktreeId, executionHostId)
  if (
    !scope?.repo ||
    runtimeTargetForOwnerEnvironment(scope.route.runtimeEnvironmentId).kind !== 'local'
  ) {
    return null
  }
  return { ...scope, repo: scope.repo }
}

export function getPullRequestTabLabel(
  worktreeId: string,
  state: AppState = useAppStore.getState(),
  executionHostId?: ExecutionHostId
): string {
  const scope = pullRequestTabScope(worktreeId, state, executionHostId)
  if (scope) {
    const { worktree, repo } = scope
    const identity = getWorktreeGitIdentityDisplay(worktree)
    const branch = identity?.kind === 'branch' ? identity.branchName : ''
    if (branch) {
      const hostedKey = getHostedReviewCacheKey(
        repo.path,
        branch,
        state.settings,
        repo.id,
        repo.connectionId,
        repo.executionHostId,
        true
      )
      const hosted = state.hostedReviewCache[hostedKey]?.data
      if (hosted) {
        return `${hosted.provider === 'gitlab' ? 'MR' : 'PR'} #${hosted.number}`
      }
      const prKey = getGitHubPRCacheKey(
        repo.path,
        repo.id,
        branch,
        state.settings,
        repo.connectionId,
        repo.executionHostId,
        true
      )
      const pr = state.prCache[prKey]?.data
      if (pr) {
        return `PR #${pr.number}`
      }
    }
    if (worktree.linkedGitLabMR != null) {
      return `MR #${worktree.linkedGitLabMR}`
    }
    const linked =
      worktree.linkedPR ??
      worktree.linkedBitbucketPR ??
      worktree.linkedAzureDevOpsPR ??
      worktree.linkedGiteaPR
    if (linked != null) {
      return `PR #${linked}`
    }
  }
  return translate('pullRequestTab.title', 'Pull Request')
}

export type ChecksPanelHostOptions = {
  worktreeId: string
  hostVisible: boolean
}

export type ChecksPanelHostTarget = {
  rightSidebarOpen: boolean
  rightSidebarTab: AppState['rightSidebarTab']
  isPanelVisible: boolean
  activeWorktree: ReturnType<typeof useActiveWorktree>
  activeWorktreeId: string | null
}

export function useSidebarChecksPanelHostTarget(): ChecksPanelHostTarget {
  const rightSidebarOpen = useAppStoreKey('rightSidebarOpen')
  const rightSidebarTab = useAppStoreKey('rightSidebarTab')
  const isSidebarOpen = rightSidebarOpen && rightSidebarTab === 'checks'
  const defaultActiveWorktree = useActiveWorktree()
  const { worktree: activeWorktree } = useChecksPanelTerminalWorktree({
    defaultActiveWorktree,
    isPanelVisible: isSidebarOpen
  })
  const activeWorktreeId = activeWorktree?.id ?? null
  const hasVisiblePrTab = useAppStore((s) =>
    isSidebarOpen ? isPullRequestTabVisibleForWorktree(s, activeWorktreeId) : false
  )
  return {
    rightSidebarOpen,
    rightSidebarTab,
    isPanelVisible: isSidebarOpen && !hasVisiblePrTab,
    activeWorktree,
    activeWorktreeId
  }
}

export function usePinnedChecksPanelHostTarget(
  host: ChecksPanelHostOptions
): ChecksPanelHostTarget {
  const activeWorktree = useAppStoreFields(
    [...OWNER_FIELDS, ...ACTIVE_OWNER_FIELDS, 'openFiles'],
    (state) => {
      const file = state.openFiles.find((entry) => entry.id === pullRequestTabId(host.worktreeId))
      const executionHostId =
        file?.operationProvenance?.generation.route.executionHostId ??
        file?.sourceControlOwnerHostId
      const scope = selectPullRequestTabScope(state, host.worktreeId, executionHostId ?? undefined)
      return scope && (!file || !sourceControlTabRouteConflicts(file, scope))
        ? scope.worktree
        : null
    }
  )
  return {
    rightSidebarOpen: false,
    rightSidebarTab: 'checks',
    isPanelVisible: host.hostVisible,
    activeWorktree,
    activeWorktreeId: activeWorktree?.id ?? host.worktreeId
  }
}

export function isPullRequestTabVisibleForWorktree(
  state: Pick<AppState, 'activeWorktreeId' | 'groupsByWorktree' | 'unifiedTabsByWorktree'>,
  worktreeId: string | null
): boolean {
  const activeWorkspaceId = state.activeWorktreeId
  if (!worktreeId || !activeWorkspaceId) {
    return false
  }
  const groups = state.groupsByWorktree[activeWorkspaceId]
  const tabs = state.unifiedTabsByWorktree[activeWorkspaceId]
  if (!groups?.length || !tabs?.length) {
    return false
  }
  for (const group of groups) {
    if (!group.activeTabId) {
      continue
    }
    const activeTab = tabs.find((tab) => tab.id === group.activeTabId)
    if (!activeTab || activeTab.contentType !== 'pull-request') {
      continue
    }
    if (pullRequestTabWorktreeId(activeTab.entityId, activeTab.worktreeId) === worktreeId) {
      return true
    }
  }
  return false
}

function resolveSideSplitTargetGroupId(placementWorkspaceId: string): string | undefined {
  const state = useAppStore.getState()
  const sourceGroupId =
    state.activeGroupIdByWorktree[placementWorkspaceId] ??
    state.groupsByWorktree[placementWorkspaceId]?.[0]?.id
  if (!sourceGroupId) {
    return undefined
  }
  return state.createEmptySplitGroup(placementWorkspaceId, sourceGroupId, 'right') ?? undefined
}

export function openPullRequestTab(
  worktreeId: string,
  options: OpenPullRequestTabOptions = {}
): boolean {
  const scope = pullRequestTabScope(worktreeId, useAppStore.getState(), options.executionHostId)
  if (!scope) {
    return false
  }
  const placementWorkspaceId = options.placementWorkspaceId ?? worktreeId
  const resolveTargetGroupId =
    options.resolveTargetGroupId ??
    (options.toSide ? () => resolveSideSplitTargetGroupId(placementWorkspaceId) : undefined)
  const state = useAppStore.getState()
  const id = pullRequestTabId(worktreeId)
  const label = getPullRequestTabLabel(worktreeId, state, options.executionHostId)
  const existing = state.openFiles.find((file) => file.id === id)
  if (existing) {
    if (sourceControlTabRouteConflicts(existing, scope)) {
      return false
    }
    const placementHasTab =
      state.unifiedTabsByWorktree?.[placementWorkspaceId]?.some(
        (tab) => tab.contentType === 'pull-request' && tab.entityId === id
      ) ?? false
    const targetGroupId = placementHasTab ? undefined : resolveTargetGroupId?.()
    // Why: the resolver may create the split group, so read state after it runs.
    openWorkspaceEditorItem(
      useAppStore.getState(),
      id,
      placementWorkspaceId,
      label,
      'pull-request',
      undefined,
      targetGroupId
    )
    return true
  }
  state.openFile(
    {
      filePath: id,
      relativePath: label,
      worktreeId,
      runtimeEnvironmentId: scope.route.runtimeEnvironmentId,
      sourceControlOwnerHostId: scope.route.executionHostId ?? undefined,
      language: 'plaintext',
      operationProvenance: {
        generation: captureWorktreeOperationGenerationSnapshot(scope.route),
        ownershipProjection: 'explicit'
      },
      mode: 'pull-request'
    },
    {
      reopenId: id,
      preview: false,
      targetGroupId: resolveTargetGroupId?.(),
      placementWorkspaceId
    }
  )
  return true
}
