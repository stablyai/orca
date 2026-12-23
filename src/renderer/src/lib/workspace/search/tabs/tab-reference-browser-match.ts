import type { ParsedTabReference } from '../../../../../../shared/tab-reference/parsed-tab-reference'
import { createRecognizedPaletteRank } from '../../../../../../shared/palette-match/palette-document'
import {
  createPaletteSearchContext,
  encodePaletteIdentity,
  preparePaletteActivity,
  type PaletteSearchContext
} from '../../../../../../shared/palette-match/palette-ranking'
import type { OtherWindowTabOverview } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import {
  resolveWorktreeBranchLabel,
  resolveWorktreeDisplayName
} from '../../display/worktree-default-display-name'
import {
  formatBrowserPaletteUrl,
  searchBrowserPages,
  type BrowserPaletteSearchResult,
  type SearchableBrowserPage
} from '@/lib/browser/palette/browser-palette-search'

const NO_RANGES = [] as const

function equalsIgnoreCase(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase())
}

/** Exact ID lookup for open browser pages (including cross-window pageIds). */
export function matchBrowserPagesByReference(
  entries: readonly SearchableBrowserPage[],
  reference: ParsedTabReference,
  otherWindowOverview: readonly OtherWindowTabOverview[] | null,
  context: PaletteSearchContext = createPaletteSearchContext(Date.now())
): BrowserPaletteSearchResult[] {
  if (reference.tabKind && reference.tabKind !== 'browser') {
    return []
  }
  const overviewPageIdsByTabKey = new Map<string, readonly string[]>()
  for (const item of otherWindowOverview ?? []) {
    if (item.contentType === 'browser' && item.pageIds?.length) {
      overviewPageIdsByTabKey.set(`${item.hostId}|${item.tabId}`, item.pageIds)
    }
  }

  const results: BrowserPaletteSearchResult[] = []
  for (const entry of entries) {
    const overviewPageIds = entry.unifiedTabId
      ? overviewPageIdsByTabKey.get(`${entry.executionHostId ?? 'local'}|${entry.unifiedTabId}`)
      : undefined
    const matched =
      equalsIgnoreCase(entry.unifiedTabId, reference.orcaTabId) ||
      equalsIgnoreCase(entry.page.id, reference.browserPageId) ||
      equalsIgnoreCase(entry.page.id, reference.orcaTabId) ||
      equalsIgnoreCase(entry.page.remoteBrowserPageId, reference.browserPageId) ||
      equalsIgnoreCase(entry.workspace.id, reference.orcaTabId) ||
      Boolean(
        reference.browserPageId &&
        overviewPageIds?.some((id) => equalsIgnoreCase(id, reference.browserPageId))
      )
    if (!matched) {
      continue
    }

    const worktreeName = resolveWorktreeDisplayName(entry.worktree)
    const branchName = resolveWorktreeBranchLabel(entry.worktree)
    const activity = preparePaletteActivity(
      entry.lastActiveAt ?? entry.lastFocusedAt ?? null,
      context
    )
    results.push({
      ...(entry.executionHostId ? { executionHostId: entry.executionHostId } : {}),
      ...(entry.ownerWindowKey ? { ownerWindowKey: entry.ownerWindowKey } : {}),
      ...(entry.unifiedTabId ? { unifiedTabId: entry.unifiedTabId } : {}),
      paletteIdentity: encodePaletteIdentity([
        'browser-page',
        entry.executionHostId ?? '',
        entry.worktree.id,
        entry.page.id
      ]),
      pageId: entry.page.id,
      workspaceId: entry.workspace.id,
      worktreeId: entry.worktree.id,
      title: entry.page.title || entry.workspace.title || formatBrowserPaletteUrl(entry.page.url),
      faviconUrl: entry.page.faviconUrl ?? entry.workspace.faviconUrl ?? null,
      url: entry.page.url,
      secondaryText: formatBrowserPaletteUrl(entry.page.url),
      secondaryMatches: [],
      workspaceLabel: null,
      repoName: entry.repoName,
      worktreeName,
      branchName,
      workspaceRanges: NO_RANGES,
      titleRanges: NO_RANGES,
      secondaryRanges: NO_RANGES,
      repoRanges: NO_RANGES,
      worktreeRanges: NO_RANGES,
      branchRanges: NO_RANGES,
      isCurrentPage: entry.isCurrentPage,
      isCurrentWorktree: entry.isCurrentWorktree,
      score:
        entry.worktreeSortIndex * 100 -
        (entry.isCurrentPage ? 4000 : entry.isCurrentWorktree ? 1000 : 0),
      qualityClass: 'exact-visible',
      rank: createRecognizedPaletteRank(),
      lastActiveAt: activity.timestamp || null,
      activity
    })
  }
  return results
}

export function searchBrowserPagesWithReference(
  entries: readonly SearchableBrowserPage[],
  query: string,
  reference: ParsedTabReference | null,
  otherWindowOverview: readonly OtherWindowTabOverview[] | null,
  context: PaletteSearchContext
): BrowserPaletteSearchResult[] {
  const standard = searchBrowserPages(entries, query, { context })
  if (!reference) {
    return standard
  }
  const refHits = matchBrowserPagesByReference(entries, reference, otherWindowOverview, context)
  if (refHits.length === 0) {
    return standard
  }
  const seen = new Set(refHits.map((hit) => hit.paletteIdentity))
  return [...refHits, ...standard.filter((item) => !seen.has(item.paletteIdentity))]
}
