import type { GhAccountBinding } from '../../../shared/github/accounts/account-binding'
import { ipcRenderer } from 'electron'
import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND } from '../../../shared/backend/desktop-core-owner-switch'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { GitHubReactionContent } from '../../../shared/github/comments/comment-types'
import {
  PR_REFRESH_BACKEND_INCARNATION,
  PR_REFRESH_BACKEND_READY,
  type GitHubPRRefreshCandidate,
  type GitHubPRRefreshEvent,
  type GitHubPRRefreshReason
} from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../shared/github/repositories/repository-identity'
import type {
  GitHubWorkItem,
  ListWorkItemsResult
} from '../../../shared/github/work-items/work-item-types'
import type {
  ListViewerPullRequestsArgs,
  ViewerPullRequestsResult
} from '#shared/github/work-items/viewer-pull-requests'
import type { GitHubCreateIssueResult } from '../../../shared/work-items/issue-mutation-types'
import type { TaskSourceContext } from '../../../shared/work-items/task-source-context'
import type { PreloadApi } from '../../api-types'

const prRefreshBackendReadyListeners = new Set<() => void>()
let prRefreshBackendIncarnation: string | undefined
let prRefreshBackendStatusVersion = 0

function updatePRRefreshBackendIncarnation(incarnation: string | undefined): void {
  if (incarnation === prRefreshBackendIncarnation) {
    return
  }
  prRefreshBackendIncarnation = incarnation
  if (incarnation) {
    for (const listener of prRefreshBackendReadyListeners) {
      listener()
    }
  }
}

ipcRenderer.on(PR_REFRESH_BACKEND_READY, (_event, incarnation: string) => {
  prRefreshBackendStatusVersion += 1
  updatePRRefreshBackendIncarnation(incarnation)
})

export const ghPullRequestsAndWorkItemsApi = {
  viewer: () => ipcRenderer.invoke('gh:viewer'),
  repoSlug: (args: { repoPath: string; repoId?: string; wakeWslDistro?: boolean }) =>
    ipcRenderer.invoke('gh:repoSlug', args),
  repoUpstream: (args: { repoPath: string; repoId?: string }) =>
    ipcRenderer.invoke('gh:repoUpstream', args),
  prForBranch: (args: {
    repoPath: string
    repoId?: string | null
    branch: string
    linkedPRNumber?: number | null
    linkedPRUrl?: string
    fallbackPRNumber?: number | null
    acceptMergedFallbackPR?: boolean
    currentHeadOid?: string | null
    wakeWslDistro?: boolean
  }) => ipcRenderer.invoke('gh:prForBranch', args),
  refreshPRNow: (args: { candidate: GitHubPRRefreshCandidate }) =>
    ipcRenderer.invoke('gh:refreshPRNow', args),
  enqueuePRRefresh: (args: {
    candidate: GitHubPRRefreshCandidate
    reason: GitHubPRRefreshReason
    priority?: number
  }) => ipcRenderer.invoke('gh:enqueuePRRefresh', args),
  reportVisiblePRRefreshCandidates: (args: {
    candidates: GitHubPRRefreshCandidate[]
    generation: number
  }) =>
    ipcRenderer.invoke('gh:reportVisiblePRRefreshCandidates', {
      ...args,
      backendIncarnation: prRefreshBackendIncarnation
    }),
  onPRRefreshBackendReady: (listener: () => void): (() => void) => {
    prRefreshBackendReadyListeners.add(listener)
    if (prRefreshBackendIncarnation) {
      listener()
    } else if (ORCA_DESKTOP_CORE_OWNER_IS_BACKEND) {
      // A window that loads after the ready notification still needs the current incarnation.
      const version = prRefreshBackendStatusVersion
      void ipcRenderer.invoke(PR_REFRESH_BACKEND_INCARNATION).then(
        (incarnation: string | null) => {
          if (incarnation && version === prRefreshBackendStatusVersion) {
            updatePRRefreshBackendIncarnation(incarnation)
          }
        },
        () => {}
      )
    }
    return () => prRefreshBackendReadyListeners.delete(listener)
  },
  onPRRefreshEvent: (callback: (event: GitHubPRRefreshEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, event: GitHubPRRefreshEvent): void =>
      callback(event)
    return subscribeToIpc('gh:prRefreshEvent', listener)
  },
  issue: (args: {
    repoPath: string
    repoId?: string | null
    repoOwnerExecutionHostId?: string
    sourceContext?: TaskSourceContext | null
    number: number
    ownerRepo?: GitHubOwnerRepo
  }) => ipcRenderer.invoke('gh:issue', args),
  workItem: (args: {
    repoPath: string
    repoId?: string | null
    sourceContext?: TaskSourceContext | null
    number: number
    type?: 'issue' | 'pr'
    wakeWslDistro?: boolean
  }) => ipcRenderer.invoke('gh:workItem', args),
  workItemByOwnerRepo: (args: {
    repoPath: string
    repoId?: string | null
    sourceContext?: TaskSourceContext | null
    owner: string
    repo: string
    host?: string
    number: number
    type: 'issue' | 'pr'
    preview?: boolean
    omitMergeSettings?: boolean
    wakeWslDistro?: boolean
  }) => ipcRenderer.invoke('gh:workItemByOwnerRepo', args),
  workItemDetails: (args: {
    expectedGhAccount?: GhAccountBinding | null
    repoPath: string
    repoId?: string | null
    sourceContext?: TaskSourceContext | null
    number: number
    type?: 'issue' | 'pr'
    ownerRepo?: GitHubOwnerRepo
    canonical?: boolean
    wakeWslDistro?: boolean
  }) => ipcRenderer.invoke('gh:workItemDetails', args),
  notifyWorkItemMutated: (args: {
    repoPath: string
    repoId?: string | null
    type: 'issue' | 'pr'
    number: number
  }): Promise<boolean> => ipcRenderer.invoke('gh:notifyWorkItemMutated', args),
  prFileContents: (args: {
    repoPath: string
    repoId?: string | null
    sourceContext?: TaskSourceContext | null
    prNumber: number
    prRepo?: GitHubOwnerRepo | null
    path: string
    oldPath?: string
    status: string
    headSha: string
    baseSha: string
    wakeWslDistro?: boolean
  }) => ipcRenderer.invoke('gh:prFileContents', args),
  listIssues: (args: { repoPath: string; repoId?: string; limit?: number }) =>
    ipcRenderer.invoke('gh:listIssues', args),
  createIssue: (args: {
    repoPath: string
    repoId?: string | null
    sourceContext?: TaskSourceContext | null
    title: string
    body: string
    labels?: string[]
    assignees?: string[]
  }): Promise<GitHubCreateIssueResult> => ipcRenderer.invoke('gh:createIssue', args),
  countWorkItems: (args: {
    repoPath: string
    repoId?: string
    query?: string
    wakeWslDistro?: boolean
  }): Promise<number> => ipcRenderer.invoke('gh:countWorkItems', args),
  listWorkItems: (args: {
    repoPath: string
    repoId?: string | null
    limit?: number
    query?: string
    page?: number
    skipExhausted?: boolean
    noCache?: boolean
    wakeWslDistro?: boolean
  }): Promise<ListWorkItemsResult<Omit<GitHubWorkItem, 'repoId'>>> =>
    ipcRenderer.invoke('gh:listWorkItems', args),
  listViewerPullRequests: (args: ListViewerPullRequestsArgs): Promise<ViewerPullRequestsResult> =>
    ipcRenderer.invoke('gh:listViewerPullRequests', args),
  prChecks: (args: {
    repoPath: string
    repoId?: string | null
    sourceContext?: TaskSourceContext | null
    prNumber: number
    headSha?: string
    prRepo?: GitHubOwnerRepo | null
    noCache?: boolean
    wakeWslDistro?: boolean
  }) => ipcRenderer.invoke('gh:prChecks', args),
  prCheckDetails: (args: {
    repoPath: string
    repoId?: string | null
    sourceContext?: TaskSourceContext | null
    checkRunId?: number
    workflowRunId?: number
    checkName?: string
    url?: string | null
    prRepo?: GitHubOwnerRepo | null
    wakeWslDistro?: boolean
  }) => ipcRenderer.invoke('gh:prCheckDetails', args),
  rerunPRCheck: (args) => ipcRenderer.invoke('gh:rerunPRCheck', args),
  rerunPRChecks: (args: {
    repoPath: string
    repoId?: string | null
    sourceContext?: TaskSourceContext | null
    prNumber: number
    headSha?: string
    expectedHeadSha?: string
    failedOnly?: boolean
    prRepo?: GitHubOwnerRepo | null
  }): Promise<{ ok: true; count: number } | { ok: false; error: string }> =>
    ipcRenderer.invoke('gh:rerunPRChecks', args),
  prComments: (args: {
    repoPath: string
    repoId?: string | null
    sourceContext?: TaskSourceContext | null
    prNumber: number
    prRepo?: GitHubOwnerRepo | null
    noCache?: boolean
    wakeWslDistro?: boolean
  }) => ipcRenderer.invoke('gh:prComments', args),
  setPRCommentReaction: (args: {
    repoPath: string
    repoId?: string | null
    sourceContext?: TaskSourceContext | null
    reactionSubjectId: string
    content: GitHubReactionContent
    reacted: boolean
    prRepo?: GitHubOwnerRepo | null
  }): Promise<boolean> => ipcRenderer.invoke('gh:setPRCommentReaction', args),
  resolveReviewThread: (args: {
    repoPath: string
    repoId?: string | null
    sourceContext?: TaskSourceContext | null
    threadId: string
    resolve: boolean
    prRepo?: GitHubOwnerRepo | null
  }): Promise<boolean> => ipcRenderer.invoke('gh:resolveReviewThread', args),
  setPRFileViewed: (args: {
    expectedGhAccount?: GhAccountBinding | null
    repoPath: string
    repoId?: string | null
    sourceContext?: TaskSourceContext | null
    prNumber: number
    prRepo?: GitHubOwnerRepo | null
    pullRequestId: string
    path: string
    viewed: boolean
  }): Promise<boolean> => ipcRenderer.invoke('gh:setPRFileViewed', args),
  updatePRTitle: (args: {
    repoPath: string
    repoId?: string | null
    prNumber: number
    title: string
    prRepo?: GitHubOwnerRepo | null
  }): Promise<boolean> => ipcRenderer.invoke('gh:updatePRTitle', args),
  mergePR: (args: {
    repoPath: string
    repoId?: string | null
    sourceContext?: TaskSourceContext | null
    prNumber: number
    method?: 'merge' | 'squash' | 'rebase'
    prRepo?: GitHubOwnerRepo | null
    expectedHeadSha?: string | null
  }): Promise<{ ok: true; queued?: boolean } | { ok: false; error: string }> =>
    ipcRenderer.invoke('gh:mergePR', args)
} satisfies Partial<PreloadApi['gh']>
