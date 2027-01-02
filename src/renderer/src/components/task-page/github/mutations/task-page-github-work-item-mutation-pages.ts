import { projectPRCheckOwner } from '../../../../../../shared/github/checks/complete-pr-check-owner'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import { taskCreatedIssueMatchesFilter } from '#shared/work-items/task-created-issue-filter-match'
import { useAppStore } from '@/store'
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
import type { PendingCreatedIssueEntry } from '@/store/github/task-records/task-page-github-work-item-registry-types'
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

/** Later edits can take a created issue out of the filter, so its current facts decide. */
function createdIssueStillMatchesFilter({ item, filter }: PendingCreatedIssueEntry): boolean {
  const current = getRegistryMergedTaskPageGitHubWorkItem(
    useAppStore.getState().githubTaskCache?.projectItem(item) ?? item,
    resolveItemSourceScope(item.repoId, item.id)
  )
  return taskCreatedIssueMatchesFilter({
    ...filter,
    state: current.state,
    title: current.title,
    labels: current.labels,
    assigneeLogins: (current.assignees ?? []).map((assignee) => assignee.login)
  }).match
}

/** Full-replace flat list: overlay + retain pending/confirmed-omitted rows. */
export function materializeTaskPageItemList(args: {
  networkItems: readonly GitHubWorkItem[]
  previousItems: readonly GitHubWorkItem[]
  queryKey: string
  /** Page slot this list will render as; created rows only ever join page zero. */
  pageIndex?: number
}): GitHubWorkItem[] {
  const overlaid = applyPendingTaskPageGitHubMutationsToItems(args.networkItems)
  // Read before release so an edited created issue still names its copy on the adopting refresh; page zero only.
  const pending =
    args.pageIndex === 0 ? listFreshTaskPageGitHubPendingCreatedIssues(args.queryKey) : []
  // Adoption is visible in raw search rows on any page: release retention wherever they land.
  const released = releaseTaskPageGitHubCreatedIssuesSeen(args.networkItems)
  const waiting = pending.filter((entry) => !released.has(entry.itemKey))
  const waitingKeys = new Set(waiting.map((entry) => entry.itemKey))
  const createdEntries = waiting.filter(createdIssueStillMatchesFilter)
  const createdKeys = new Set(createdEntries.map((entry) => entry.itemKey))
  // Pending first so an edited created issue keeps its copy; previousItems in page order so page one beats later pages.
  const shownHosts = new Map<string, GitHubWorkItem['repoHostId']>()
  for (const item of [...pending.map((entry) => entry.item), ...args.previousItems]) {
    const k = taskPageGitHubItemKey(item.repoId, item.id)
    if (!shownHosts.has(k)) {
      shownHosts.set(k, item.repoHostId)
    }
  }
  const byKey = new Map<string, GitHubWorkItem>()
  for (const item of overlaid) {
    const k = taskPageGitHubItemKey(item.repoId, item.id)
    const isOtherCopy = shownHosts.has(k) && shownHosts.get(k) !== item.repoHostId
    // Keep blocking the other copy while waiting for the creating copy's search, even if edits took it out of the filter.
    if (!isOtherCopy || (!byKey.has(k) && !waitingKeys.has(k))) {
      byKey.set(k, item)
    }
  }
  // Created rows come last so a copy already on the page, with its later edits, wins.
  for (const item of [...args.previousItems, ...createdEntries.map((entry) => entry.item)]) {
    const k = taskPageGitHubItemKey(item.repoId, item.id)
    if (byKey.has(k)) {
      continue
    }
    // Retain pending rows for rollback and query-sticky confirmed exits for search lag; other confirms must not become stale ghosts.
    const hasPending = hasPendingTaskPageGitHubOpsForItem(item.repoId, item.id)
    const sticky = getStickyHideEntry(k)
    const hasConfirmedStickyHide =
      hasConfirmedAuthorityForItem(item.repoId, item.id) && sticky?.queryKey === args.queryKey
    if (!hasPending && !hasConfirmedStickyHide && !createdKeys.has(k)) {
      continue
    }
    const scope = resolveItemSourceScope(item.repoId, item.id)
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
    queryKey: args.queryKey,
    pageIndex: args.authorityPage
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
      pageIndex: args.visiblePage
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
