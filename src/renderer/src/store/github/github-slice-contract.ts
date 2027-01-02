import type { StoreApi } from 'zustand'
import type { GitHubSourceCollections } from './sources/source-collections'
import type { TaskChange } from './task-records/task-change'
import type { GitHubTaskRecordCache } from './task-records/task-record-cache'
import type { ClassifiedError } from '../../../../shared/errors/classified-error'
import type { PRCheckDetail, PRCheckRunDetails } from '../../../../shared/github/checks/check-types'
import type {
  GitHubCommentResult,
  GitHubReactionContent,
  PRComment
} from '../../../../shared/github/comments/comment-types'
import type {
  GitHubPRRefreshEvent,
  PRSnapshotReply,
  GitHubPRRefreshReason
} from '../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import type { IssueInfo, PRInfo } from '../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { IssueSourcePreference } from '../../../../shared/repository/repo-types'
import type {
  GitHubProjectFieldMutationValue,
  GitHubProjectTable
} from '../../../../shared/github/projects/project-types'
import type {
  GetProjectViewTableResult,
  GitHubProjectMutationResult
} from '../../../../shared/github/projects/project-result-types'
import type { GetProjectViewTableArgs } from '../../../../shared/github/projects/project-request-types'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  CacheEntry,
  FetchOptions,
  GitHubPRFallbackSource,
  ProjectViewCacheEntry,
  RepoScopedFetchOptions,
  WorkItemsCacheError,
  WorkItemsCacheSources
} from './cache/cache-model'
import type { GitHubPatchWorkItemOptions } from './work-items/work-item-patch-options'
import type {
  ProjectRowContentPatch,
  ProjectRowContentUpdate
} from './projects/project-row-content'
import type { PRRefreshState, PRRefreshStateClearToken } from './refresh/pr-refresh-state'

/** One repo in a work-item fan-out. */
export type GitHubWorkItemRepoArg = {
  repoId: string
  path: string
  executionHostId?: string | null
  sourceContext?: TaskSourceContext | null
  /** Its host is known unreachable: answer as that request's failure without dialling. */
  hostUnreachable?: boolean
}

/** Per-repo failure detail returned by `fetchWorkItemsAcrossRepos` without polluting `workItemsCache`. */
export type GitHubWorkItemsFailedRepo = {
  repoId: string
  path: string
  executionHostId?: string | null
  sourceContext?: TaskSourceContext | null
  message: string
  errorType: ClassifiedError['type']
}

export type GitHubSlice = {
  githubSourceCollections: GitHubSourceCollections
  githubTaskCache: GitHubTaskRecordCache
  prCache: Record<string, CacheEntry<PRInfo>>
  issueCache: Record<string, CacheEntry<IssueInfo>>
  checksCache: Record<string, CacheEntry<PRCheckDetail[]>>
  commentsCache: Record<string, CacheEntry<PRComment[]>>
  /** Resolve/unresolve requests in flight: comments cacheKey + threadId -> threadId. */
  reviewThreadResolutionsInFlight: Record<string, string>
  prRefreshSequences: Record<string, number>
  prRefreshStates: Record<string, PRRefreshState>
  prVisibleRefreshGeneration: number
  /** Scrolling changes these lists every few frames. Only the review schedulers need to know. */
  reviewVisibility: StoreApi<{
    cards: readonly string[]
    reported: readonly string[]
  }>
  setVisibleReviewCardWorktreeIds: (ids: readonly string[]) => void
  /** Workspaces whose PRs an open item page shows; refreshed as visible sidebar rows are. */
  visibleItemPageReviewWorktreeIds: readonly string[]
  setVisibleItemPageReviewWorktreeIds: (ids: readonly string[]) => void
  // Why: keyed by repoId + limit + query so same-path repos on different SSH targets don't share results.
  workItemsCache: Record<string, CacheEntry<readonly GitHubWorkItem[]>>
  fetchPRForBranch: (
    repoPath: string,
    branch: string,
    options?: RepoScopedFetchOptions & {
      worktreeId?: string
      linkedPRNumber?: number | null
      fallbackPRNumber?: number | null
      fallbackPRSource?: GitHubPRFallbackSource | null
      reason?: GitHubPRRefreshReason
      userRefresh?: boolean
      selected?: boolean
      /** A refresh timer's read or retry: no use of an idle WSL host (#46567). */
      background?: boolean
      onReadOutcome?: (outcome: PRSnapshotReply) => void
      signal?: AbortSignal
    }
  ) => Promise<PRInfo | null>
  fetchIssue: (
    repoPath: string,
    number: number,
    /** `background`: a card's poll, which must not hold an idle WSL host up or wake it. */
    options?: RepoScopedFetchOptions & { ownerRepo?: GitHubOwnerRepo; background?: boolean }
  ) => Promise<IssueInfo | null>
  /** A saved edit reaches every cached read of that issue: workspace cards and their hovers. */
  applyConfirmedIssueChange: (item: GitHubWorkItem, change: TaskChange) => void
  fetchPRChecks: (
    repoPath: string,
    prNumber: number,
    branch?: string,
    headSha?: string,
    prRepo?: GitHubOwnerRepo | null,
    options?: RepoScopedFetchOptions & {
      throwOnError?: boolean
      /** Refresh or a check action: a user act that may start a stopped WSL distro. */
      wakeWslDistro?: boolean
      userRefresh?: boolean
      /** The checks panel's own timer: a paired host may answer at its PR auto-refresh cadence. */
      background?: boolean
    }
  ) => Promise<PRCheckDetail[]>
  fetchPRCheckDetails: (
    repoPath: string,
    args: {
      checkRunId?: number
      workflowRunId?: number
      checkName?: string
      url?: string | null
      prRepo?: GitHubOwnerRepo | null
    },
    /** `wakeWslDistro`: a check action, a user act that may start a stopped WSL distro. */
    options?: RepoScopedFetchOptions & { wakeWslDistro?: boolean }
  ) => Promise<PRCheckRunDetails | null>
  fetchPRComments: (
    repoPath: string,
    prNumber: number,
    /** `wakeWslDistro`: a user act that may start the repo's stopped WSL distro. */
    options?: RepoScopedFetchOptions & {
      prRepo?: GitHubOwnerRepo | null
      userRefresh?: boolean
      wakeWslDistro?: boolean
    }
  ) => Promise<PRComment[]>
  /** Null when the provider is unavailable and there is no cached result. */
  readPRComments: (
    ...args: Parameters<GitHubSlice['fetchPRComments']>
  ) => Promise<PRComment[] | null>
  addPRConversationComment: (
    repoPath: string,
    prNumber: number,
    body: string,
    options?: RepoScopedFetchOptions & { prRepo?: GitHubOwnerRepo | null }
  ) => Promise<GitHubCommentResult>
  addPRReviewCommentReply: (
    repoPath: string,
    prNumber: number,
    commentId: number,
    body: string,
    options?: RepoScopedFetchOptions & {
      prRepo?: GitHubOwnerRepo | null
      threadId?: string
      path?: string
      line?: number
    }
  ) => Promise<GitHubCommentResult>
  setPRCommentReaction: (
    repoPath: string,
    prNumber: number,
    reactionSubjectId: string,
    content: GitHubReactionContent,
    reacted: boolean,
    options?: RepoScopedFetchOptions & { prRepo?: GitHubOwnerRepo | null }
  ) => Promise<boolean>
  patchCachedPRComments: (
    repoPath: string,
    prNumber: number,
    updater: (comments: PRComment[]) => PRComment[],
    options?: RepoScopedFetchOptions & { prRepo?: GitHubOwnerRepo | null }
  ) => void
  resolveReviewThread: (
    repoPath: string,
    prNumber: number,
    threadId: string,
    resolve: boolean,
    options?: RepoScopedFetchOptions & { prRepo?: GitHubOwnerRepo | null }
  ) => Promise<boolean>
  initGitHubCache: () => Promise<void>
  refreshAllGitHub: () => void
  refreshGitHubForWorktree: (worktreeId: string, executionHostId?: string) => void
  refreshGitHubForWorktreeIfStale: (
    worktreeId: string,
    trigger?: 'activation' | 'agent-completion'
  ) => void
  enqueueGitHubPRRefresh: (
    worktreeId: string,
    reason: GitHubPRRefreshReason,
    priority?: number,
    executionHostId?: string
  ) => void
  reportVisibleGitHubPRRefreshCandidates: (
    worktreeIds: string[],
    generation: number
  ) => Promise<void>
  bumpGitHubPRVisibleRefreshGeneration: () => void
  applyGitHubPRRefreshEvent: (event: GitHubPRRefreshEvent) => void
  getEffectiveGitHubPRRefreshState: (cacheKey: string, now?: number) => PRRefreshState | undefined
  expireGitHubPRRefreshState: (
    cacheKey: string,
    token: PRRefreshStateClearToken,
    now?: number
  ) => void
  /** SWR: returns cached work items immediately (null if none) and fires a background refresh when stale. */
  getCachedWorkItems: (
    repoId: string,
    limit: number,
    query: string,
    repoPath?: string,
    sourceContext?: TaskSourceContext | null
  ) => readonly GitHubWorkItem[] | null
  /** Select only sources/error, avoiding item-array equality cost. */
  getWorkItemsSourcesAndError: (
    repoId: string,
    limit: number,
    query: string,
    repoPath?: string
  ) => { sources: WorkItemsCacheSources | null; error: WorkItemsCacheError | null }
  /** Sources are query-independent: fall back to this repo row's other reads (any query or limit, same binding, own cache scopes) until primary populates. Return one stable reference; replaced entries preserve equality across unchanged writes. */
  getWorkItemsAnySourcesForRepo: (
    repoId: string,
    limit: number,
    repoPath?: string
  ) => WorkItemsCacheSources | null
  fetchWorkItems: (
    repoId: string,
    repoPath: string,
    limit: number,
    query: string,
    options?: FetchOptions
  ) => Promise<readonly GitHubWorkItem[] | undefined>
  /** Fan out across repos with stale-cache fallback; failedCount matches failedRepos.length and counts only failures without data. githubUnavailable means all eligible GitHub sources failed reachability, even if stale results remain. */
  fetchWorkItemsAcrossRepos: (
    repos: GitHubWorkItemRepoArg[],
    perRepoLimit: number,
    displayLimit: number,
    query: string,
    options?: FetchOptions
  ) => Promise<
    | {
        items: GitHubWorkItem[]
        failedCount: number
        failedRepos: GitHubWorkItemsFailedRepo[]
        githubUnavailable: boolean
        requestFailureCount?: number
      }
    | undefined
  >
  /** Fetch one numbered provider page. Pagination pages remain renderer-local. */
  fetchWorkItemsNextPage: (
    repos: GitHubWorkItemRepoArg[],
    perRepoLimit: number,
    displayLimit: number,
    query: string,
    page: number,
    options?: Pick<FetchOptions, 'noCache' | 'requireComplete' | 'wakeWslDistro'> & {
      skipExhausted?: boolean
    }
  ) => Promise<
    | {
        items: GitHubWorkItem[]
        failedCount: number
        errorTypes: ClassifiedError['type'][]
      }
    | undefined
  >
  /** Count items and derive pages from the largest per-repo result set. */
  countWorkItemsAcrossRepos: (
    repos: GitHubWorkItemRepoArg[],
    query: string,
    perRepoLimit: number,
    options?: Pick<FetchOptions, 'wakeWslDistro'>
  ) => Promise<{ totalCount: number; totalPages: number } | undefined>
  /** Fire-and-forget prefetch to warm the cache before the page mounts (hover/focus of the "new workspace" buttons). */
  prefetchWorkItems: (
    repoId: string,
    repoPath: string,
    limit?: number,
    query?: string,
    options?: Pick<FetchOptions, 'sourceContext' | 'wakeWslDistro'>
  ) => void
  patchWorkItem: (
    itemId: string,
    /** A function patch applies one operation's change to each matching copy's current value. */
    patch: Partial<GitHubWorkItem> | ((row: GitHubWorkItem) => Partial<GitHubWorkItem>),
    repoId?: string | null,
    options?: GitHubPatchWorkItemOptions
  ) => void
  /** Source preference changes bump this nonce; cache eviction alone does not trigger fetch effects. */
  workItemsInvalidationNonce: number
  /** Persist preference, patch local repo and invalidate every repoId query key so alternate caches cannot retain the old source. */
  setIssueSourcePreference: (
    repoId: string,
    repoPath: string,
    preference: IssueSourcePreference,
    /** Required: a twin's rows share the id, so only the caller's row host names which one changed. */
    hostId: ExecutionHostId
  ) => Promise<void>
  /** Drops the row's entries on every host scope; `hostId` names the row so a same-id twin on another host keeps its own. */
  evictGitHubRepoCaches: (repoId: string, repoPath?: string, hostId?: ExecutionHostId) => void
  projectViewCache: Record<string, ProjectViewCacheEntry<GitHubProjectTable>>
  /** `sourceTarget` names the board's row-less source host; the focused server is never read. */
  fetchProjectViewTable: (
    sourceTarget: RuntimeClientTarget,
    args: GetProjectViewTableArgs,
    options?: FetchOptions
  ) => Promise<GetProjectViewTableResult>
  updateProjectFieldValue: (
    cacheKey: string,
    rowId: string,
    fieldId: string,
    value: GitHubProjectFieldMutationValue
  ) => Promise<GitHubProjectMutationResult>
  clearProjectFieldValue: (
    cacheKey: string,
    rowId: string,
    fieldId: string
  ) => Promise<GitHubProjectMutationResult>
  patchProjectIssueOrPr: (
    cacheKey: string,
    rowId: string,
    updates: ProjectRowContentUpdate
  ) => Promise<GitHubProjectMutationResult>
  patchProjectRowIssueType: (
    cacheKey: string,
    rowId: string,
    issueType: { id: string; name: string; color: string | null; description: string | null } | null
  ) => Promise<GitHubProjectMutationResult>
  /** Patch ProjectV2 content without IPC; patchWorkItem updates only workItemsCache and leaves boards stale. */
  patchProjectRowContent: (cacheKey: string, rowId: string, patch: ProjectRowContentPatch) => void
}
