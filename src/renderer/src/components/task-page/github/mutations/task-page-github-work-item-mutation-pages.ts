import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { projectPRCheckOwner } from '../../../../../../shared/github/checks/complete-pr-check-owner'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import { parseGitHubIssueOrPRLink } from '../../../../../../shared/github/repositories/links'
import { sortWorkItemsByRecency } from '../../../../../../shared/work-items/work-item-order'
import { getRegistryMergedTaskPageGitHubWorkItem } from './task-page-github-work-item-mutation-composition'
import {
  getStickyHideEntry,
  hasConfirmedAuthorityForItem,
  hasPendingTaskPageGitHubOpsForItem,
  resolveItemSourceScope
} from '@/store/github/task-records/task-page-github-work-item-mutation-registry'
import {
  taskPageGitHubRepoKey,
  taskPageGitHubItemKey
} from '@/store/github/task-records/task-page-github-work-item-mutation-keys'
import type { TaskPageGitHubPatchWorkItem } from './task-page-github-work-item-mutation-types'

export function patchTaskPageGitHubWorkItemPages(
  pages: readonly (GitHubWorkItem[] | null)[],
  itemKey: { id: string; repoId: string; repoHostId: ExecutionHostId | undefined },
  patch: Partial<GitHubWorkItem>,
  shouldPatch?: (item: GitHubWorkItem) => boolean
): (GitHubWorkItem[] | null)[] {
  let nextPages: (GitHubWorkItem[] | null)[] | undefined
  pages.forEach((page, pageIndex) => {
    if (!page) {
      return
    }
    let nextPage: GitHubWorkItem[] | undefined
    page.forEach((item, itemIndex) => {
      if (
        item.id !== itemKey.id ||
        item.repoId !== itemKey.repoId ||
        // A caller that knows no host still patches by repo, as before.
        (itemKey.repoHostId && item.repoHostId && item.repoHostId !== itemKey.repoHostId) ||
        (shouldPatch && !shouldPatch(item))
      ) {
        return
      }
      nextPage ??= page.slice()
      nextPage[itemIndex] = projectPRCheckOwner(
        patch,
        projectPRCheckOwner(item, { ...item, ...patch })
      )
    })
    if (nextPage) {
      nextPages ??= pages.slice()
      nextPages[pageIndex] = nextPage
    }
  })
  return nextPages ?? (pages as (GitHubWorkItem[] | null)[])
}

/** Match each item to pending/confirmed authority by repoId + itemId + remembered sourceScope. */
export function applyPendingTaskPageGitHubMutationsToItems(
  items: readonly GitHubWorkItem[]
): GitHubWorkItem[] {
  return items.map((item) => {
    const sourceScope = resolveItemSourceScope(taskPageGitHubRepoKey(item), item.id)
    return getRegistryMergedTaskPageGitHubWorkItem(item, sourceScope)
  })
}

export function reapplyPendingTaskPageGitHubMutationsToCache(args: {
  items: readonly GitHubWorkItem[]
  patchWorkItem: TaskPageGitHubPatchWorkItem
  sourceContextByRepoId?: ReadonlyMap<string, TaskSourceContext | null | undefined>
}): void {
  for (const item of args.items) {
    const sourceScope = resolveItemSourceScope(taskPageGitHubRepoKey(item), item.id)
    const hasAuthority =
      hasPendingTaskPageGitHubOpsForItem(taskPageGitHubRepoKey(item), item.id) ||
      hasConfirmedAuthorityForItem(taskPageGitHubRepoKey(item), item.id)
    if (!hasAuthority) {
      continue
    }
    const merged = getRegistryMergedTaskPageGitHubWorkItem(item, sourceScope)
    args.patchWorkItem(
      item.id,
      {
        state: merged.state,
        ...(merged.type === 'issue' ? { stateReason: merged.stateReason } : {}),
        assignees: merged.assignees,
        reviewRequests: merged.reviewRequests,
        autoMergeEnabled: merged.autoMergeEnabled
      },
      item.repoId,
      {
        repoHostId: item.repoHostId,
        sourceContext: args.sourceContextByRepoId?.get(taskPageGitHubRepoKey(item)),
        ownerRepo: parseGitHubIssueOrPRLink(item.url)?.slug
      }
    )
  }
}

/** Full-replace flat list: overlay + retain pending/confirmed-omitted rows. */
export function materializeTaskPageItemList(args: {
  networkItems: readonly GitHubWorkItem[]
  previousItems: readonly GitHubWorkItem[]
  queryKey: string
}): GitHubWorkItem[] {
  const overlaid = applyPendingTaskPageGitHubMutationsToItems(args.networkItems)
  const byKey = new Map(
    overlaid.map((item) => [taskPageGitHubItemKey(taskPageGitHubRepoKey(item), item.id), item])
  )
  for (const item of args.previousItems) {
    const k = taskPageGitHubItemKey(taskPageGitHubRepoKey(item), item.id)
    if (byKey.has(k)) {
      continue
    }
    // Retain pending rows for rollback and query-sticky confirmed exits for search lag; other confirms must not become stale ghosts.
    const hasPending = hasPendingTaskPageGitHubOpsForItem(taskPageGitHubRepoKey(item), item.id)
    const sticky = getStickyHideEntry(k)
    const hasConfirmedStickyHide =
      hasConfirmedAuthorityForItem(taskPageGitHubRepoKey(item), item.id) &&
      sticky?.queryKey === args.queryKey
    if (!hasPending && !hasConfirmedStickyHide) {
      continue
    }
    const scope = resolveItemSourceScope(taskPageGitHubRepoKey(item), item.id)
    byKey.set(k, getRegistryMergedTaskPageGitHubWorkItem(item, scope))
  }
  // Why: match the cross-repo aggregate and mobile order so retained rows keep their slot.
  return sortWorkItemsByRecency([...byKey.values()], (item) => item)
}

export function reconcileTaskPagePagesAfterQuietRefresh(args: {
  pages: readonly (GitHubWorkItem[] | null)[]
  queryKey: string
  authorityPage: number
  authorityItems: readonly GitHubWorkItem[]
  membershipChanged: boolean
  visiblePage?: number
  visibleItems?: readonly GitHubWorkItem[]
}): (GitHubWorkItem[] | null)[] {
  const next = [...args.pages]
  const lastPage = args.visiblePage ?? args.authorityPage
  while (next.length <= lastPage) {
    next.push(null)
  }
  next[args.authorityPage] = materializeTaskPageItemList({
    networkItems: args.authorityItems,
    previousItems: args.pages[args.authorityPage] ?? [],
    queryKey: args.queryKey
  })
  if (args.visiblePage !== undefined && args.visibleItems !== undefined) {
    if (args.membershipChanged) {
      for (let page = args.authorityPage + 1; page < args.visiblePage; page++) {
        next[page] = null
      }
    }
    next[args.visiblePage] = materializeTaskPageItemList({
      networkItems: args.visibleItems,
      previousItems: args.pages[args.visiblePage] ?? [],
      queryKey: args.queryKey
    })
  }
  if (args.membershipChanged) {
    next.length = lastPage + 1
  }
  return next
}

/** In-place overlay per page; preserves multi-page structure; no retain. */
export function overlayPendingOnTaskPagePages(
  pages: readonly GitHubWorkItem[][]
): GitHubWorkItem[][] {
  return pages.map((page) => applyPendingTaskPageGitHubMutationsToItems(page))
}
