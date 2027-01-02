import type { GitLabProjectRef } from '#shared/gitlab/gitlab-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { GitRemoteIdentity } from '#shared/git/remotes/git-remote-identity'
import type {
  GitHubPRMergeMethodSettings,
  ProviderCheckSummary
} from '#shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '#shared/github/repositories/repository-identity'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { HostedReviewDecision } from '#shared/source-control/hosted-review/hosted-review-contracts'

export type RepoSummary = {
  id: string
  displayName: string
  path: string
  badgeColor?: string
  kind?: 'git' | 'folder'
  connectionId?: string | null
  executionHostId?: ExecutionHostId | null
  issueSourcePreference?: IssueSourcePreference
  upstream?: { owner: string; repo: string; host?: string } | null
  gitRemoteIdentity?: GitRemoteIdentity | null
  hiddenAt?: number
}

export type IssueSourcePreference = 'upstream' | 'origin' | 'auto'

export type GitHubWorkItem = {
  id: string
  type: 'issue' | 'pr'
  number: number
  title: string
  state: 'open' | 'closed' | 'merged' | 'draft'
  url: string
  labels: string[]
  updatedAt: string
  createdAt?: string
  author: string | null
  branchName?: string
  baseRefName?: string
  headSha?: string
  isCrossRepository?: boolean
  additions?: number
  deletions?: number
  changedFiles?: number
  repoId: string
  repoName: string
  prRepo?: GitHubOwnerRepo
  apiHost?: string
  reviewDecision?: string | null
  reviewRequests?: GitHubAssignableUser[]
  checksSummary?: ProviderCheckSummary
  mergeable?: GitHubPRMergeableState
  mergeStateStatus?: string | null
  autoMergeEnabled?: boolean
  autoMergeAllowed?: boolean | null
  mergeQueueRequired?: boolean | null
  mergeMethodSettings?: GitHubPRMergeMethodSettings
  namedBySearch?: boolean
}

type GitHubAssignableUser = {
  login: string
  name?: string | null
  avatarUrl?: string | null
}

type GitHubPRMergeableState = 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'

export type GitHubRepoSources = {
  issues: GitHubOwnerRepo | null
  prs: GitHubOwnerRepo | null
  originCandidate?: GitHubOwnerRepo | null
  upstreamCandidate: GitHubOwnerRepo | null
}

export type TasksSupportState =
  | { kind: 'unknown'; client: RpcClient | null }
  | { kind: 'supported'; client: RpcClient }
  | { kind: 'unsupported'; client: RpcClient }

export type GitLabWorkItem = {
  id: string
  type: 'issue' | 'mr'
  number: number
  title: string
  state: 'opened' | 'closed' | 'merged' | 'locked' | 'draft'
  url: string
  labels: string[]
  createdAt?: string
  updatedAt: string
  author: string | null
  branchName?: string
  baseRefName?: string
  isCrossRepository?: boolean
  projectRef?: GitLabProjectRef
  checksSummary?: ProviderCheckSummary
  mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
  reviewDecision?: HostedReviewDecision
  reviewerCount?: number
  repoId: string
  repoName: string
}

// A Gitea row in the GitHub/GitLab shape, so the hosted list and workspace paths read it alike.
export type GiteaTaskWorkItem = {
  id: number
  type: 'issue' | 'pr'
  number: number
  title: string
  state: 'open' | 'closed' | 'merged'
  draft: boolean
  url: string
  createdAt?: string
  updatedAt: string
  author: string | null
  repoId: string
  repoName: string
}

// Require only unguarded reader fields; optional host fields retain consumer fallbacks.
export type GitLabTodo = {
  id: number
  actionName: string
  targetType?: string
  targetIid?: number | null
  targetTitle?: string
  targetUrl: string
  projectPath: string
  authorUsername?: string
  updatedAt: string
  state?: 'pending' | 'done'
}

export type SetupDecision = 'inherit' | 'run' | 'skip'

export type SetupRunPolicy = 'ask' | 'run-by-default' | 'skip-by-default'

type LinearProject = {
  id: string
  name: string
  url?: string
  color?: string
}

export type LinearIssueChild = {
  id: string
  identifier: string
  title: string
  url: string
}

export type LinearState = {
  id: string
  name: string
  type: string
  color?: string
  position?: number
}

export type LinearTeam = {
  id: string
  workspaceId?: string
  workspaceName?: string
  name: string
  key: string
}

export type DetailComment = {
  id: string | number
  author?: string
  authorAvatarUrl?: string
  user?: { displayName?: string }
  isBot?: boolean
  // True when the host's gh/glab account wrote it; older hosts send it only for GitHub GraphQL reads.
  viewerDidAuthor?: boolean
  body: string
  /** Signed addresses of its private pictures, by the address in the text. */
  bodyImageUrls?: Record<string, string>
  createdAt?: string
  /** Written here and not yet confirmed by the computer. */
  sending?: boolean
  /** When this phone heard that its own comment was saved. */
  savedAt?: number
  url?: string
  // Preserve provider tokens: GitHub sends +1/-1/etc.; GitLab may omit content.
  reactions?: Array<{
    content?: string
    count: number
  }>
  path?: string
  line?: number
  startLine?: number
  threadId?: string
  isResolved?: boolean
  /** GitHub's reason for hiding it; absent from older hosts. */
  hiddenReason?: string
}

export type GitHubDetailCheck = {
  name: string
  status: string
  conclusion?: string | null
  url?: string | null
}

export type DetailPayload =
  | {
      provider: 'github'
      targetKey?: string
      body: string
      bodyUnavailable?: boolean
      imageUrls?: Record<string, string>
      comments: DetailComment[]
      commentsLoaded?: boolean
      labels: string[]
      assignees: string[]
      headSha?: string
      mergeMethodSettings?: GitHubPRMergeMethodSettings
      checks: GitHubDetailCheck[]
    }
  | {
      provider: 'gitlab'
      body: string
      comments: DetailComment[]
      labels: string[]
      assignees: string[]
      headSha?: string
      pipelineJobs: {
        id?: number
        name: string
        stage: string
        status: string
        allowFailure?: boolean
        webUrl?: string | null
        duration?: number | null
      }[]
    }
  | {
      provider: 'gitea'
      // The task key the read was for, so a late write result never lands on another item.
      targetKey: string
      body: string
      comments: DetailComment[]
      labels: string[]
      assignees: string[]
      checks: GitHubDetailCheck[]
    }
  | {
      provider: 'linear'
      description: string
      imageUrls?: Record<string, string>
      comments: DetailComment[]
      commentsLoaded?: false
      labels: string[]
      assignee?: string
      project?: LinearProject
      children: LinearIssueChild[]
    }
  | {
      provider: 'jira'
      description: string
      comments: DetailComment[]
      commentsLoaded?: false
      labels: string[]
      assignee?: string
      projectName: string
      issueTypeName: string
      priorityName?: string
    }

export function detailPayloadBody(payload: DetailPayload): string {
  return payload.provider === 'linear' || payload.provider === 'jira'
    ? payload.description
    : payload.body
}
