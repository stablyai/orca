import { captureWorktreeOperationGenerationSnapshot } from '../../workspace/ownership/worktree-operation-generation'
import {
  findFirstIndexedWorktree,
  findIndexedWorktreeOwnerForHost
} from '../../workspace/ownership/worktree-runtime-owner-index'
import { findIndexedRepoOwnerForHost } from '../../workspace/ownership/repo-owner-index'
import {
  resolveWorktreeOperationRoute,
  resolveWorktreeOperationRouteForHost,
  type WorktreeOperationRouteState
} from '../../workspace/ownership/worktree-operation-route'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import {
  useActiveWorktree,
  useWorktreeById
} from '@/store/workspaces/selection/use-selected-worktree'
import { useChecksPanelTerminalWorktree } from '@/components/right-sidebar/checks-panel/refresh/use-checks-panel-terminal-worktree'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  buildRestoredPullRequestOpenFile,
  PULL_REQUEST_TAB_ID_SUFFIX,
  pullRequestTabId,
  pullRequestTabWorktreeId
} from '@/store/slices/editor/tabs/editor-tab-content-type'
import { openWorkspaceEditorItem } from '@/store/slices/editor/tabs/workspace-editor-item'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { readCachedRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { PULL_REQUEST_TAB_CAPABILITY } from '../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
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
}

type PullRequestTabScopeState = WorktreeOperationRouteState &
  Pick<AppState, 'repos' | 'worktreesByRepo'>

export function pullRequestTabScope(
  worktreeId: string,
  state: PullRequestTabScopeState = useAppStore.getState(),
  executionHostId?: ExecutionHostId
) {
  const worktrees = selectWorktreesByRepo(state)
  const route = executionHostId
    ? resolveWorktreeOperationRouteForHost(state, worktreeId, executionHostId)
    : resolveWorktreeOperationRoute(state, worktreeId)
  if (!route) {
    return null
  }
  const worktree = route.executionHostId
    ? findIndexedWorktreeOwnerForHost(worktrees, worktreeId, route.executionHostId)
    : findFirstIndexedWorktree(worktrees, worktreeId)
  const repo =
    worktree &&
    route.executionHostId &&
    findIndexedRepoOwnerForHost(state.repos, worktree.repoId, route.executionHostId)
  return worktree && repo && repo.kind !== 'folder'
    ? {
        worktree,
        route,
        repo,
        target: runtimeTargetForOwnerEnvironment(route.runtimeEnvironmentId)
      }
    : null
}

export function pullRequestTabSupport(worktreeId: string): boolean | null {
  const scope = pullRequestTabScope(worktreeId)
  if (!scope) {
    return null
  }
  return scope.target.kind === 'local'
    ? true
    : readCachedRuntimeEnvironmentCapability(
        scope.target.environmentId,
        PULL_REQUEST_TAB_CAPABILITY
      )
}

export async function probePullRequestTabSupport(worktreeId: string): Promise<boolean | null> {
  const scope = pullRequestTabScope(worktreeId)
  if (!scope) {
    return null
  }
  return scope.target.kind === 'local'
    ? true
    : runtimeEnvironmentSupportsCapability(scope.target.environmentId, PULL_REQUEST_TAB_CAPABILITY)
}

export function getPullRequestTabLabel(
  worktreeId: string,
  state: AppState = useAppStore.getState()
): string {
  const scope = pullRequestTabScope(worktreeId, state)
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
  const rightSidebarOpen = useAppStore((s) => s.rightSidebarOpen)
  const rightSidebarTab = useAppStore((s) => s.rightSidebarTab)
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
  const activeWorktree = useWorktreeById(host.worktreeId)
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

export async function openPullRequestTab(
  worktreeId: string,
  options: OpenPullRequestTabOptions = {}
): Promise<boolean> {
  let supported: boolean | null
  try {
    supported = await probePullRequestTabSupport(worktreeId)
  } catch {
    return false
  }
  if (!supported) {
    return false
  }
  const scope = pullRequestTabScope(worktreeId)
  if (!scope) {
    return false
  }
  const placementWorkspaceId = options.placementWorkspaceId ?? worktreeId
  const resolveTargetGroupId =
    options.resolveTargetGroupId ??
    (options.toSide ? () => resolveSideSplitTargetGroupId(placementWorkspaceId) : undefined)
  const state = useAppStore.getState()
  const existing = state.unifiedTabsByWorktree?.[worktreeId]?.find(
    (tab) => tab.contentType === 'pull-request'
  )
  const id = existing?.entityId ?? pullRequestTabId(worktreeId)
  const label = getPullRequestTabLabel(worktreeId, state)
  if (state.openFiles.some((file) => file.id === id)) {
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
