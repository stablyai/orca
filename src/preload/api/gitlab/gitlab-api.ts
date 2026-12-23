import type { TaskSourceContext } from '../../../shared/work-items/task-source-context'
import type { ClassifiedError } from '../../../shared/errors/classified-error'
import type {
  GetGitLabRateLimitResult,
  GitLabAssignableUser,
  GitLabAuthDiagnostic,
  GitLabCommentResult,
  GitLabDiscussionResolveResult,
  GitLabIssueInfo,
  GitLabIssueUpdate,
  GitLabJobTraceResult,
  GitLabMergeMRResult,
  GitLabMRFile,
  GitLabMRFileContents,
  GitLabMRInlineCommentInput,
  GitLabMRReviewersUpdateResult,
  GitLabMRUpdate,
  GitLabMRInvolvement,
  GitLabProjectRef,
  GitLabRetryJobResult,
  GitLabTodo,
  GitLabViewer,
  GitLabWorkItem,
  GitLabWorkItemDetails,
  ListMergeRequestsResult,
  MRInfo,
  MRListState
} from '../../../shared/gitlab/gitlab-types'

export type GitLabRepoSelectorArgs = {
  repoPath: string
  repoId?: string | null
  sourceContext?: TaskSourceContext | null
  /** Desktop IPC-only owner guard; web adapters remove it before runtime RPC. */
  repoOwnerExecutionHostId?: string
}

export type GitLabApi = {
  viewer: () => Promise<GitLabViewer | null>
  diagnoseAuth: () => Promise<GitLabAuthDiagnostic>
  rateLimit: (args?: { force?: boolean; host?: string | null }) => Promise<GetGitLabRateLimitResult>
  projectSlug: (args: GitLabRepoSelectorArgs) => Promise<GitLabProjectRef | null>
  mrForBranch: (
    args: GitLabRepoSelectorArgs & {
      branch: string
      linkedMRIid?: number | null
    }
  ) => Promise<MRInfo | null>
  mr: (args: GitLabRepoSelectorArgs & { iid: number }) => Promise<MRInfo | null>
  listMRs: (
    args: GitLabRepoSelectorArgs & {
      state?: MRListState
      page?: number
      perPage?: number
      query?: string
      involvement?: GitLabMRInvolvement
      /** A user act (Refresh, a picker click) may start the repo's stopped WSL distro (E9). */
      wakeWslDistro?: boolean
    }
  ) => Promise<ListMergeRequestsResult>
  /** The merged filter excludes issues. */
  listWorkItems: (
    args: GitLabRepoSelectorArgs & {
      state?: MRListState
      page?: number
      perPage?: number
      query?: string
      wakeWslDistro?: boolean
    }
  ) => Promise<ListMergeRequestsResult>
  issue: (args: GitLabRepoSelectorArgs & { number: number }) => Promise<GitLabIssueInfo | null>
  listIssues: (
    args: GitLabRepoSelectorArgs & {
      state?: 'opened' | 'closed' | 'all'
      assignee?: string
      limit?: number
      page?: number
      query?: string
      wakeWslDistro?: boolean
    }
  ) => Promise<{
    items: GitLabWorkItem[]
    /** Optional while paired with a host older than issue pagination. */
    totalPages?: number
    error?: ClassifiedError
  }>
  createIssue: (
    args: GitLabRepoSelectorArgs & {
      title: string
      body: string
    }
  ) => Promise<{ ok: true; number: number; url: string } | { ok: false; error: string }>
  updateIssue: (
    args: GitLabRepoSelectorArgs & {
      number: number
      updates: GitLabIssueUpdate
    }
  ) => Promise<{ ok: true } | { ok: false; error: string }>
  addIssueComment: (
    args: GitLabRepoSelectorArgs & {
      number: number
      body: string
    }
  ) => Promise<GitLabCommentResult>
  listLabels: (args: GitLabRepoSelectorArgs & { wakeWslDistro?: boolean }) => Promise<string[]>
  listAssignableUsers: (
    args: GitLabRepoSelectorArgs & { wakeWslDistro?: boolean }
  ) => Promise<GitLabAssignableUser[]>
  /** Cross-project user-scoped todos (gitlab.com/dashboard/todos). */
  todos: (args: GitLabRepoSelectorArgs & { wakeWslDistro?: boolean }) => Promise<GitLabTodo[]>
  workItemDetails: (
    args: GitLabRepoSelectorArgs & {
      iid: number
      type: 'issue' | 'mr'
      includeReviewDetails?: boolean
      /** A checks-panel poll: refused rather than booting a stopped WSL distro. */
      background?: boolean
      projectRef?: GitLabProjectRef | null
    }
  ) => Promise<GitLabWorkItemDetails | null>
  mrFileContents: (
    args: GitLabRepoSelectorArgs & {
      projectRef?: GitLabProjectRef | null
      path: string
      oldPath?: string
      status: GitLabMRFile['status']
      baseSha: string
      headSha: string
      /** A Reload or expand click; a section scrolled into view stays passive. */
      wakeWslDistro?: boolean
    }
  ) => Promise<GitLabMRFileContents>
  closeMR: (
    args: GitLabRepoSelectorArgs & {
      iid: number
      projectRef?: GitLabProjectRef | null
    }
  ) => Promise<{ ok: true } | { ok: false; error: string }>
  reopenMR: (
    args: GitLabRepoSelectorArgs & {
      iid: number
      projectRef?: GitLabProjectRef | null
    }
  ) => Promise<{ ok: true } | { ok: false; error: string }>
  mergeMR: (
    args: GitLabRepoSelectorArgs & {
      iid: number
      projectRef?: GitLabProjectRef | null
      method?: 'merge' | 'squash' | 'rebase'
    }
  ) => Promise<GitLabMergeMRResult>
  updateMR: (
    args: GitLabRepoSelectorArgs & {
      iid: number
      projectRef?: GitLabProjectRef | null
      updates: GitLabMRUpdate
    }
  ) => Promise<{ ok: true } | { ok: false; error: string }>
  updateMRReviewers: (
    args: GitLabRepoSelectorArgs & {
      iid: number
      reviewerIds: number[]
      projectRef?: GitLabProjectRef | null
    }
  ) => Promise<GitLabMRReviewersUpdateResult>
  addMRComment: (
    args: GitLabRepoSelectorArgs & {
      iid: number
      body: string
    }
  ) => Promise<GitLabCommentResult>
  addMRInlineComment: (
    args: GitLabRepoSelectorArgs & {
      iid: number
      input: GitLabMRInlineCommentInput
      projectRef?: GitLabProjectRef | null
    }
  ) => Promise<GitLabCommentResult>
  resolveMRDiscussion: (
    args: GitLabRepoSelectorArgs & {
      iid: number
      discussionId: string
      resolved: boolean
      projectRef?: GitLabProjectRef | null
    }
  ) => Promise<GitLabDiscussionResolveResult>
  jobTrace: (
    args: GitLabRepoSelectorArgs & {
      jobId: number
      projectRef?: GitLabProjectRef | null
      logExcerpt?: boolean
    }
  ) => Promise<GitLabJobTraceResult>
  retryJob: (
    args: GitLabRepoSelectorArgs & {
      jobId: number
      projectRef?: GitLabProjectRef | null
    }
  ) => Promise<GitLabRetryJobResult>
  workItemByPath: (
    args: GitLabRepoSelectorArgs & {
      host: string
      path: string
      iid: number
      type: 'issue' | 'mr'
    }
  ) => Promise<Omit<GitLabWorkItem, 'repoId'> | null>
}
