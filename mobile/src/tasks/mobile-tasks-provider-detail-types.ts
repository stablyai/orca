import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import type { GitRemoteIdentity } from '../../../src/shared/git/remotes/git-remote-identity'
import type { ProviderCheckSummary } from '../../../src/shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../src/shared/github/repositories/repository-identity'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { HostedReviewDecision } from '../../../src/shared/source-control/hosted-review/hosted-review-contracts'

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
  reviewDecision?: string | null
  reviewRequests?: GitHubAssignableUser[]
  latestReviews?: GitHubPRReviewSummary[]
  checksSummary?: ProviderCheckSummary
  mergeable?: GitHubPRMergeableState
  mergeStateStatus?: string | null
  autoMergeEnabled?: boolean
  autoMergeAllowed?: boolean | null
  mergeQueueRequired?: boolean | null
}

export type GitHubAssignableUser = {
  login: string
  name?: string | null
  avatarUrl?: string | null
}

export type GitHubPRReviewSummary = {
  login: string
  state?: string | null
  avatarUrl?: string | null
}

export type GitHubPRMergeableState = 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'

export type GitHubPRReviewerRow = {
  login: string
  name?: string | null
  avatarUrl?: string | null
  stateLabel: string
}

export type GitHubRepoSources = {
  issues: GitHubOwnerRepo | null
  prs: GitHubOwnerRepo | null
  originCandidate?: GitHubOwnerRepo | null
  upstreamCandidate: GitHubOwnerRepo | null
}

export type TaskRuntimeStatus = {
  capabilities?: string[]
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
  projectRef?: { host: string; path: string }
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

export type GitPushTarget = {
  remoteName: string
  branchName: string
  remoteUrl?: string
}

export type SetupDecision = 'inherit' | 'run' | 'skip'

export type SetupRunPolicy = 'ask' | 'run-by-default' | 'skip-by-default'

export type LinearProject = {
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
  createdAt?: string
  url?: string
  // Preserve provider tokens: GitHub sends +1/-1/etc.; GitLab may omit content. The legacy emoji map is not the wire vocabulary.
  reactions?: Array<{
    content?: string
    count: number
  }>
  path?: string
  line?: number
  startLine?: number
  threadId?: string
  isResolved?: boolean
}

// Unknown viewed states must reach equality checks unchanged; status stays closed because it round-trips to host validation.
export type GitHubDetailFile = {
  path: string
  oldPath?: string
  status?: 'added' | 'modified' | 'removed' | 'renamed' | 'copied' | 'changed' | 'unchanged'
  additions?: number
  deletions?: number
  isBinary?: boolean
  viewerViewedState?: string
}

export type GitHubDetailCheck = {
  name: string
  status: string
  conclusion?: string | null
  url?: string | null
}

// Consumers guard every field; too-large flags are absent when a side was not skipped.
export type GitHubPRFileContents = {
  original?: string
  modified?: string
  originalIsBinary?: boolean
  modifiedIsBinary?: boolean
  originalTooLarge?: boolean
  modifiedTooLarge?: boolean
}

export type DetailPayload =
  | {
      provider: 'github'
      targetKey?: string
      body: string
      bodyUnavailable?: boolean
      comments: DetailComment[]
      labels: string[]
      assignees: string[]
      reviewDecision?: string | null
      reviewRequests: GitHubAssignableUser[]
      latestReviews: GitHubPRReviewSummary[]
      headSha?: string
      baseSha?: string
      pullRequestId?: string
      checks: GitHubDetailCheck[]
      files: GitHubDetailFile[]
    }
  | {
      provider: 'gitlab'
      body: string
      comments: DetailComment[]
      labels: string[]
      assignees: string[]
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
      comments: DetailComment[]
      labels: string[]
      assignee?: string
      project?: LinearProject
      children: LinearIssueChild[]
    }
  | {
      provider: 'jira'
      description: string
      comments: DetailComment[]
      labels: string[]
      assignee?: string
      projectName: string
      issueTypeName: string
      priorityName?: string
    }

export type GitHubDetailPayload = Extract<DetailPayload, { provider: 'github' }>

export function detailPayloadBody(payload: DetailPayload): string {
  return payload.provider === 'linear' || payload.provider === 'jira'
    ? payload.description
    : payload.body
}
