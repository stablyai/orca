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
  /** This pick's lookup, which submit awaits instead of fetching twice; dropped on failure so submit retries. */
  pending?: Promise<GitHubPrStartPoint>
}

export type SmartGitLabMrStartPointSelection = {
  kind: 'gitlab-mr'
  repoId: string
  item: GitLabWorkItem
  pending?: Promise<GitLabMrStartPoint>
  /** Create awaits this lookup and shows its failure, so the picker stays quiet. */
  failureReportedBySubmit?: boolean
}

export type SmartSourceSelection =
  | SmartGitHubPrStartPointSelection
  | SmartGitLabMrStartPointSelection
  | { kind: 'github-submit-lookup'; query: string }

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
