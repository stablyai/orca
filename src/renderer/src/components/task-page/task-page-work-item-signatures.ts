import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'

// Why the host: a twin's two hosts return the same PR under one repo id.
export function taskPageWorkItemKey(item: GitHubWorkItem): string {
  return `${item.repoId}\u0000${item.repoHostId ?? ''}\u0000${item.id}`
}

export function sortedStrings(values: readonly string[] | undefined): string {
  return [...(values ?? [])].sort().join('\u0000')
}

function sortedLogins(users: readonly { login: string | null | undefined }[] | undefined): string {
  return [...(users ?? [])]
    .map((user) => user.login ?? '')
    .sort()
    .join('\u0000')
}

function sortedLabelColors(colors: Readonly<Record<string, string>> | undefined): string {
  if (!colors) {
    return ''
  }
  return Object.entries(colors)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, color]) => `${name}:${color}`)
    .join('\u0000')
}

export function taskPageWorkItemStatusSignature(item: GitHubWorkItem): string {
  return JSON.stringify([
    item.type,
    item.number,
    item.title,
    item.state,
    item.url,
    item.author,
    item.branchName ?? null,
    item.baseRefName ?? null,
    sortedStrings(item.labels),
    sortedLabelColors(item.labelColors),
    sortedLogins(item.assignees),
    sortedLogins(item.reviewRequests),
    // Lane inputs: a later team lookup can change them without moving updatedAt; null keeps "not read" apart from empty.
    item.reviewTeamRequests ? sortedStrings(item.reviewTeamRequests) : null,
    item.viewerTeamReviewRequested ?? null,
    item.changesRequestedBy ? sortedStrings(item.changesRequestedBy) : null,
    item.reviewDecision ?? null,
    item.checksSummary?.state ?? null,
    item.checksSummary?.total ?? null,
    item.checksSummary?.failed ?? null,
    item.checksSummary?.cancelled ?? null,
    item.checksSummary?.passed ?? null,
    item.checksSummary?.scope ?? null,
    item.checksSummary?.pending ?? null,
    item.checksSummary?.actionRequired ?? null,
    item.checksSummary?.neutral ?? null,
    item.mergeable ?? null,
    item.autoMergeEnabled ?? null,
    item.autoMergeAllowed ?? null,
    item.mergeQueueRequired ?? null,
    item.viewerCanMerge ?? null,
    item.mergeStateStatus ?? null,
    item.updatedAt
  ])
}

export function taskPageWorkItemKeyOrderSignature(items: readonly GitHubWorkItem[]): string {
  return items.map(taskPageWorkItemKey).join('\u0000')
}

export function taskPageWorkItemPaginationBoundary(
  items: readonly GitHubWorkItem[]
): string | null {
  return items.at(-1)?.updatedAt ?? null
}
