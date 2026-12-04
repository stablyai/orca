import type {
  GitHubPrStartPoint,
  GitLabMrStartPoint,
  GitPushTarget
} from '../../../../../shared/worktree/types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import { getWorkspaceSourceProvider } from '../../../../../shared/new-workspace/workspace-source'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import type { SmartGitHubSubmitResolution } from '@/lib/work-items/github/smart-github-submit'
import {
  resolveGitHubWorkItemIdentity,
  type GitHubWorkItemIdentity
} from '../../../../../shared/new-workspace/github-work-item-identity'

export type PendingSmartGitHubSubmitResolution =
  | { kind: 'none' }
  | (SmartGitHubSubmitResolution & { kind: 'metadata-only' })
  | (SmartGitHubSubmitResolution & {
      kind: 'pr-start-point'
      baseBranch: string
      compareBaseRef?: string
      pushTarget?: GitPushTarget
      branchNameOverride?: string
    })

export type SmartGitHubPrStartPointSelection = {
  kind: 'github-pr'
  repoId: string
  item: GitHubWorkItem
  resolved?: GitHubPrStartPoint
  // In-flight lookup; submit awaits it instead of starting a second parallel fetch of the same refs.
  pending?: Promise<GitHubPrStartPoint>
}

export type SmartSourceSelection =
  | SmartGitHubPrStartPointSelection
  | {
      kind: 'gitlab-mr'
      repoId: string
      item: GitLabWorkItem
      resolved?: GitLabMrStartPoint
      pending?: Promise<GitLabMrStartPoint>
    }
  | { kind: 'github-submit-lookup'; query: string }
  // Marks an unseeded GitLab MR submit in flight; any base change clears the ref and cancels the apply.
  | { kind: 'gitlab-mr-submit' }

export function getGitHubLinkedWorkItemIdentity(
  item: LinkedWorkItemSummary | null | undefined
): GitHubWorkItemIdentity | null {
  if (!item || getWorkspaceSourceProvider(item) !== 'github') {
    return null
  }
  return resolveGitHubWorkItemIdentity({
    type: item.type as 'issue' | 'pr',
    number: item.number,
    url: item.url
  })
}

export function normalizeGitHubLinkedWorkItem(
  item: LinkedWorkItemSummary | null | undefined
): LinkedWorkItemSummary | null {
  if (!item || getWorkspaceSourceProvider(item) !== 'github') {
    return item ?? null
  }
  const identity = getGitHubLinkedWorkItemIdentity(item)
  if (!identity || (identity.type === item.type && identity.number === item.number)) {
    return item
  }
  return { ...item, type: identity.type, number: identity.number }
}
