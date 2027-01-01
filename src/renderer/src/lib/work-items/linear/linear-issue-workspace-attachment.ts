import { isWorktreeRetiredByRemoval } from '#shared/worktree/removal/removal-visibility'
import type { LinearIssue } from '#shared/linear/issue-types'
import { getWorkspaceAttachments } from '#shared/workspace-attachments/workspace-attachments'
import type { Worktree } from '#shared/worktree/types'
import {
  getLinearOrganizationUrlKeyFromIssueUrl,
  parseLinearIssueInput
} from '#shared/linear/links'

export type LinearIssueAttachmentRef = Pick<LinearIssue, 'identifier'> &
  Partial<Pick<LinearIssue, 'workspaceId' | 'url'>>

// Why: main gives every pre-workspace saved key this id, so it does not identify one Linear workspace.
const LEGACY_LINEAR_WORKSPACE_ID = 'legacy'

type LinearIssueWorkspaceAttachmentIndex = ReadonlyMap<string, readonly Worktree[]>

export function normalizeLinearIdentifier(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed) {
    return null
  }
  const parsed = parseLinearIssueInput(trimmed)
  return (parsed?.identifier ?? trimmed).toUpperCase()
}

function scopeMatchScore(args: {
  issueWorkspaceId?: string | null
  worktreeWorkspaceId?: string | null
  issueOrganizationUrlKey?: string | null
  worktreeOrganizationUrlKey?: string | null
}): number | null {
  const issueWorkspaceId = args.issueWorkspaceId?.trim() || null
  const worktreeWorkspaceId = args.worktreeWorkspaceId?.trim() || null
  // Why: when both sides declare a workspace, refuse cross-workspace identifier collisions.
  if (issueWorkspaceId && worktreeWorkspaceId && issueWorkspaceId !== worktreeWorkspaceId) {
    return null
  }

  const sameWorkspaceId = Boolean(
    issueWorkspaceId && worktreeWorkspaceId && issueWorkspaceId !== LEGACY_LINEAR_WORKSPACE_ID
  )
  const issueOrgKey = args.issueOrganizationUrlKey?.trim().toLowerCase() || null
  const worktreeOrgKey = args.worktreeOrganizationUrlKey?.trim().toLowerCase() || null
  if (!sameWorkspaceId && issueOrgKey && worktreeOrgKey && issueOrgKey !== worktreeOrgKey) {
    return null
  }

  const sameOrgKey = Boolean(issueOrgKey && worktreeOrgKey && issueOrgKey === worktreeOrgKey)
  return Number(sameWorkspaceId) + Number(sameOrgKey)
}

export function findScopedLinearAttachment(
  candidates: readonly Worktree[],
  issue: LinearIssueAttachmentRef
): Worktree | null {
  const issueOrganizationUrlKey = getLinearOrganizationUrlKeyFromIssueUrl(issue.url)
  let best: Worktree | null = null
  let bestScore = -1
  for (const worktree of candidates) {
    const identifier = normalizeLinearIdentifier(issue.identifier)
    const scores = getWorkspaceAttachments(worktree)
      .filter(
        (item) =>
          item.provider === 'linear' &&
          normalizeLinearIdentifier(item.identifier ?? item.linearIdentifier) === identifier
      )
      .map((item) =>
        scopeMatchScore({
          issueWorkspaceId: issue.workspaceId,
          worktreeWorkspaceId: item.linearWorkspaceId,
          issueOrganizationUrlKey,
          worktreeOrganizationUrlKey:
            item.linearOrganizationUrlKey ?? getLinearOrganizationUrlKeyFromIssueUrl(item.url)
        })
      )
      .filter((score): score is number => score !== null)
    const score = scores.length ? Math.max(...scores) : null
    if (
      score != null &&
      (score > bestScore ||
        (score === bestScore && best && worktree.lastActivityAt > best.lastActivityAt))
    ) {
      best = worktree
      bestScore = score
    }
  }
  return best
}

export function linearIssueWorkspaceCandidates(
  worktrees: readonly Worktree[],
  issueIdentifier: string
): Worktree[] {
  const identifier = normalizeLinearIdentifier(issueIdentifier)
  if (!identifier) {
    return []
  }
  return worktrees.filter(
    (worktree) =>
      !worktree.isArchived &&
      !isWorktreeRetiredByRemoval(worktree) &&
      getWorkspaceAttachments(worktree).some(
        (item) =>
          item.provider === 'linear' &&
          normalizeLinearIdentifier(item.identifier ?? item.linearIdentifier) === identifier
      )
  )
}

export function findLinearIssueWorkspaceAttachment(
  worktrees: readonly Worktree[],
  issue: LinearIssueAttachmentRef
): Worktree | null {
  return findScopedLinearAttachment(
    linearIssueWorkspaceCandidates(worktrees, issue.identifier),
    issue
  )
}

/** Index once per worktree list so issue rows need map lookups rather than repeated parsing/scanning. */
export function buildLinearIssueWorkspaceAttachmentIndex(
  worktrees: readonly Worktree[]
): LinearIssueWorkspaceAttachmentIndex {
  const index = new Map<string, Worktree[]>()
  for (const worktree of worktrees) {
    if (worktree.isArchived || isWorktreeRetiredByRemoval(worktree)) {
      continue
    }
    const identifiers = new Set(
      getWorkspaceAttachments(worktree)
        .filter((item) => item.provider === 'linear')
        .map((item) => normalizeLinearIdentifier(item.identifier ?? item.linearIdentifier))
    )
    for (const identifier of identifiers) {
      if (!identifier) {
        continue
      }
      const bucket = index.get(identifier)
      if (bucket) {
        bucket.push(worktree)
      } else {
        index.set(identifier, [worktree])
      }
    }
  }
  return index
}

export function findLinearIssueWorkspaceAttachmentInIndex(
  index: LinearIssueWorkspaceAttachmentIndex,
  issue: LinearIssueAttachmentRef
): Worktree | null {
  const identifier = normalizeLinearIdentifier(issue.identifier)
  if (!identifier) {
    return null
  }
  const candidates = index.get(identifier)
  return candidates ? findScopedLinearAttachment(candidates, issue) : null
}
