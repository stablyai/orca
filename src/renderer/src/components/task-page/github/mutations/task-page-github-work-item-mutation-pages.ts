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
  listFreshTaskPageGitHubPendingCreatedIssues,
  releaseTaskPageGitHubCreatedIssuesSeen,
  resolveItemSourceScope
} from '@/store/github/task-records/task-page-github-work-item-mutation-registry'
import { taskPageGitHubItemKey } from '@/store/github/task-records/task-page-github-work-item-mutation-keys'
import type { TaskPageGitHubPatchWorkItem } from './task-page-github-work-item-mutation-types'

export function patchTaskPageGitHubWorkItemPages(
  pages: readonly (GitHubWorkItem[] | null)[],
  itemKey: { id: string; repoId: string },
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
function applyPendingTaskPageGitHubMutationsToItems(
  items: readonly GitHubWorkItem[]
): GitHubWorkItem[] {
  return items.map((item) => {
    const sourceScope = resolveItemSourceScope(item.repoId, item.id)
    return getRegistryMergedTaskPageGitHubWorkItem(item, sourceScope)
  })
}

export function reapplyPendingTaskPageGitHubMutationsToCache(args: {
  items: readonly GitHubWorkItem[]
  patchWorkItem: TaskPageGitHubPatchWorkItem
  sourceContextByRepoId?: ReadonlyMap<string, TaskSourceContext | null | undefined>
}): void {
  for (const item of args.items) {
    const sourceScope = resolveItemSourceScope(item.repoId, item.id)
    const hasAuthority =
      hasPendingTaskPageGitHubOpsForItem(item.repoId, item.id) ||
      hasConfirmedAuthorityForItem(item.repoId, item.id)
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
        sourceContext: args.sourceContextByRepoId?.get(item.repoId),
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
  /** Page slot this list will render as; created rows only ever join page zero. */
  pageIndex?: number
  /** Row budget of the page; an injected created row trims the oldest slot instead of growing it. */
  pageSize?: number
}): GitHubWorkItem[] {
  const overlaid = applyPendingTaskPageGitHubMutationsToItems(args.networkItems)
  const byKey = new Map(overlaid.map((item) => [taskPageGitHubItemKey(item.repoId, item.id), item]))
  // Adoption is visible in raw search rows on any page: release retention wherever they land.
  const releasedKeys = releaseTaskPageGitHubCreatedIssuesSeen(args.networkItems)
  // Why page zero only: the created row stands in for page one of the current query until search catches up.
  const createdEntries =
    args.pageIndex === 0
      ? listFreshTaskPageGitHubPendingCreatedIssues(args.queryKey).filter(
          (entry) => !releasedKeys.has(entry.itemKey)
        )
      : []
  const pendingCreatedKeys = new Set(createdEntries.map((entry) => entry.itemKey))
  const protectedKeys = new Set(pendingCreatedKeys)
  for (const item of args.previousItems) {
    const k = taskPageGitHubItemKey(item.repoId, item.id)
    if (byKey.has(k)) {
      continue
    }
    // Retain pending rows for rollback and query-sticky confirmed exits for search lag; other confirms must not become stale ghosts.
    const hasPending = hasPendingTaskPageGitHubOpsForItem(item.repoId, item.id)
    const sticky = getStickyHideEntry(k)
    const hasConfirmedStickyHide =
      hasConfirmedAuthorityForItem(item.repoId, item.id) && sticky?.queryKey === args.queryKey
    if (!hasPending && !hasConfirmedStickyHide && !pendingCreatedKeys.has(k)) {
      continue
    }
    protectedKeys.add(k)
    const scope = resolveItemSourceScope(item.repoId, item.id)
    byKey.set(k, getRegistryMergedTaskPageGitHubWorkItem(item, scope))
  }
  let createdOnPage = false
  for (const entry of createdEntries) {
    if (byKey.has(entry.itemKey) || !pendingCreatedKeys.has(entry.itemKey)) {
      continue
    }
    // Why merge like the retention path: a drawer-side optimistic op on the new row must ride the same overlay.
    byKey.set(
      entry.itemKey,
      getRegistryMergedTaskPageGitHubWorkItem(
        entry.item,
        resolveItemSourceScope(entry.repoId, entry.itemId)
      )
    )
    createdOnPage = true
  }
  // Why also on retention: the row may already sit on the page from the previous materialize; the budget applies either way.
  createdOnPage ||= createdEntries.some(
    (entry) => pendingCreatedKeys.has(entry.itemKey) && byKey.has(entry.itemKey)
  )
  // Why: match the cross-repo aggregate and mobile order so retained rows keep their slot.
  const sorted = sortWorkItemsByRecency([...byKey.values()], (item) => item)
  // Evict repeatedly from the tail (several issues can be created before indexing), skipping
  // protected rows: a created or retained row, or one an in-flight operation still owns.
  if (createdOnPage && args.pageSize !== undefined) {
    for (let index = sorted.length - 1; index >= 0 && sorted.length > args.pageSize; index -= 1) {
      const item = sorted[index]
      const k = taskPageGitHubItemKey(item.repoId, item.id)
      if (!protectedKeys.has(k) && !hasPendingTaskPageGitHubOpsForItem(item.repoId, item.id)) {
        sorted.splice(index, 1)
      }
    }
  }
  return sorted
}

export function reconcileTaskPagePagesAfterQuietRefresh(args: {
  pages: readonly (GitHubWorkItem[] | null)[]
  queryKey: string
  authorityPage: number
  authorityItems: readonly GitHubWorkItem[]
  membershipChanged: boolean
  visiblePage?: number
  visibleItems?: readonly GitHubWorkItem[]
  pageSize?: number
}): (GitHubWorkItem[] | null)[] {
  const next = [...args.pages]
  const lastPage = args.visiblePage ?? args.authorityPage
  while (next.length <= lastPage) {
    next.push(null)
  }
  next[args.authorityPage] = materializeTaskPageItemList({
    networkItems: args.authorityItems,
    previousItems: args.pages[args.authorityPage] ?? [],
    queryKey: args.queryKey,
    pageIndex: args.authorityPage,
    pageSize: args.pageSize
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
      queryKey: args.queryKey,
      pageIndex: args.visiblePage,
      pageSize: args.pageSize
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
  // Why no adoption release here: callers feed rendered pages that already contain the
  // injected stub; releasing from them would retire retention before search caught up.
  // Raw fetched rows release through materializeTaskPageItemList instead.
  return pages.map((page) => applyPendingTaskPageGitHubMutationsToItems(page))
}
/**
 * After adoption on a fetched page, drop the stub copies still sitting on other cached pages
 * (#98799). Returns the same array identity when nothing changed.
 */
export function pruneTaskPagePagesAfterCreatedRelease(
  pages: readonly (GitHubWorkItem[] | null)[],
  releasedKeys: ReadonlySet<string>,
  fetchedPage: number
): (GitHubWorkItem[] | null)[] {
  if (releasedKeys.size === 0) {
    return pages as (GitHubWorkItem[] | null)[]
  }
  return pages.map((page, index) => {
    if (index === fetchedPage || !page) {
      return page
    }
    const kept = page.filter(
      (item) => !releasedKeys.has(taskPageGitHubItemKey(item.repoId, item.id))
    )
    return kept.length === page.length ? page : kept
  })
}
