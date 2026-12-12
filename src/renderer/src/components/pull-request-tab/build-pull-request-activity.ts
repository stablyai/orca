import type { PRCheckDetail } from '../../../../shared/github/checks/check-types'
import type { GitHubIssueTimelineItem } from '../../../../shared/github/comments/comment-types'
import {
  getPRCommentGroupId,
  getPRCommentGroupRoot,
  type PRCommentGroup
} from '../../../../shared/source-control/review-comments/pr-comment-groups'

export type PullRequestOpenedInfo = {
  author: string
  authorAvatarUrl?: string
  createdAt: string
}

export type PullRequestActivityItem =
  | { kind: 'opened'; id: string; timestamp: string; author: string; authorAvatarUrl?: string }
  | { kind: 'event'; id: string; timestamp: string; event: GitHubIssueTimelineItem }
  | {
      kind: 'commit_group'
      id: string
      timestamp: string
      actor: string
      actorAvatarUrl: string
      commits: GitHubIssueTimelineItem[]
    }
  | { kind: 'check'; id: string; timestamp: string; check: PRCheckDetail }
  | { kind: 'checks_passed'; id: string; timestamp: string; count: number }
  | { kind: 'comment_group'; id: string; timestamp: string; group: PRCommentGroup }

const KIND_PRIORITY: Record<PullRequestActivityItem['kind'], number> = {
  opened: 0,
  commit_group: 1,
  event: 2,
  check: 3,
  checks_passed: 3,
  comment_group: 4
}

export function parseActivityTimestamp(timestamp: string): number {
  const value = Date.parse(timestamp)
  return Number.isFinite(value) ? value : 0
}

const isFailing = (c: PRCheckDetail['conclusion']): boolean =>
  c === 'failure' || c === 'timed_out' || c === 'action_required'
const isPassing = (c: PRCheckDetail['conclusion']): boolean =>
  c === 'success' || c === 'neutral' || c === 'skipped'

export function buildPullRequestActivity(
  events: readonly GitHubIssueTimelineItem[],
  commentGroups: readonly PRCommentGroup[],
  checks: readonly PRCheckDetail[],
  opened?: PullRequestOpenedInfo | null
): PullRequestActivityItem[] {
  const entries: { item: PullRequestActivityItem; ts: number; order: number }[] = []
  const push = (item: PullRequestActivityItem): void => {
    entries.push({ item, ts: parseActivityTimestamp(item.timestamp), order: entries.length })
  }

  if (opened?.author && opened.createdAt) {
    push({
      kind: 'opened',
      id: `opened:${opened.createdAt}`,
      timestamp: opened.createdAt,
      author: opened.author,
      authorAvatarUrl: opened.authorAvatarUrl
    })
  }
  for (const event of events) {
    push({ kind: 'event', id: `event:${event.id}`, timestamp: event.createdAt, event })
  }

  let hasAnyFailure = false
  let hasAnyIncomplete = false
  let passedCount = 0
  let latestPassedAt: string | null = null
  let latestPassedTs = -Infinity
  for (const check of checks) {
    if (check.status !== 'completed') {
      hasAnyIncomplete = true
    } else if (isFailing(check.conclusion)) {
      hasAnyFailure = true
      if (check.completedAt) {
        push({
          kind: 'check',
          id: `check:${check.checkRunId ?? check.gitlabJobId ?? check.name}:${check.completedAt}`,
          timestamp: check.completedAt,
          check
        })
      }
    } else if (isPassing(check.conclusion)) {
      passedCount += 1
      if (check.completedAt) {
        const ts = parseActivityTimestamp(check.completedAt)
        if (ts >= latestPassedTs) {
          latestPassedTs = ts
          latestPassedAt = check.completedAt
        }
      }
    }
  }
  if (!hasAnyFailure && !hasAnyIncomplete && passedCount > 0 && latestPassedAt) {
    push({
      kind: 'checks_passed',
      id: `checks:passed:${latestPassedAt}`,
      timestamp: latestPassedAt,
      count: passedCount
    })
  }

  for (const group of commentGroups) {
    push({
      kind: 'comment_group',
      id: `comment:${getPRCommentGroupId(group)}`,
      timestamp: getPRCommentGroupRoot(group).createdAt,
      group
    })
  }

  entries.sort(
    (a, b) =>
      a.ts - b.ts || KIND_PRIORITY[a.item.kind] - KIND_PRIORITY[b.item.kind] || a.order - b.order
  )

  // Coalesce consecutive committed events by the same actor into one push entry.
  const result: PullRequestActivityItem[] = []
  for (const { item } of entries) {
    if (item.kind === 'event' && item.event.event === 'committed') {
      const prev = result.at(-1)
      if (prev && prev.kind === 'commit_group' && prev.actor === item.event.actor) {
        prev.commits.push(item.event)
        prev.timestamp = item.timestamp
        continue
      }
      result.push({
        kind: 'commit_group',
        id: `commits:${item.event.id}`,
        timestamp: item.timestamp,
        actor: item.event.actor,
        actorAvatarUrl: item.event.actorAvatarUrl,
        commits: [item.event]
      })
      continue
    }
    result.push(item)
  }
  return result
}
