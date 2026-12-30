import { isBlankBrowserUrl } from '../../../../../shared/browser/browser-blank-page'
import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { isClipboardTextByteLengthOverLimit } from '../../../../../shared/clipboard/clipboard-text'
import { compareBaseSensitivityLocaleText } from '../../../../../shared/i18n/locale-text-collators'
import {
  comparePaletteTabResults,
  isOmniboxPaletteTabFieldAllowed,
  matchPaletteTabDocument,
  preparePaletteTabQuery
} from '../../../../../shared/palette-match/tab-match'
import { buildPaletteTabDocument } from '../../../../../shared/palette-match/tab-document'
import {
  resolveWorktreeBranchLabel,
  resolveWorktreeDisplayName
} from '../../workspace/display/worktree-default-display-name'
import { getRelativePathInsideRoot } from '@/lib/path'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { MatchRange } from '../../../../../shared/palette-match/normalized-text'
import type {
  PaletteDocument,
  PaletteDocumentRank
} from '../../../../../shared/palette-match/palette-document'
import type { PaletteResultQualityClass } from '../../../../../shared/palette-match/match-quality'
import {
  createPaletteSearchContext,
  encodePaletteIdentity,
  preparePaletteActivity,
  type PaletteActivityRank,
  type PaletteSearchContext
} from '../../../../../shared/palette-match/palette-ranking'

const NO_RANGES: readonly MatchRange[] = []

export type SearchableBrowserPage = {
  page: BrowserPage
  workspace: BrowserWorkspace
  worktree: Worktree
  repoName: string
  worktreeSortIndex: number
  executionHostId?: ExecutionHostId
  /** Set when this browser tab comes from the cross-window overview and lives in another window. */
  ownerWindowKey?: string
  unifiedTabId?: string
  isCurrentPage: boolean
  isCurrentWorktree: boolean
  /** Last time the owning browser workspace was focused; null when never focused. */
  lastActiveAt?: number | null
  lastFocusedAt?: number
  /** Normalized field index, built once per entry rather than per keystroke. */
  document: PaletteDocument
}

export type BrowserPaletteSearchResult = {
  /** Worktree ids collide across hosts; activation must not resolve by id alone. */
  executionHostId?: ExecutionHostId
  ownerWindowKey?: string
  unifiedTabId?: string
  paletteIdentity: string
  pageId: string
  workspaceId: string
  worktreeId: string
  title: string
  faviconUrl: string | null
  /** Raw page URL, so callers can dedupe a row against another list of destinations. */
  url: string
  /** Workspace-relative when inside it; set for document previews, whose `url` is blank. */
  documentPath?: string
  secondaryText: string
  /** Matched formatted/raw URLs with highlight offsets into each `text`; exposes hits beyond the displayed URL. */
  secondaryMatches: readonly { text: string; ranges: readonly MatchRange[] }[]
  workspaceLabel: string | null
  repoName: string
  worktreeName: string
  branchName: string
  workspaceRanges: readonly MatchRange[]
  titleRanges: readonly MatchRange[]
  secondaryRanges: readonly MatchRange[]
  repoRanges: readonly MatchRange[]
  worktreeRanges: readonly MatchRange[]
  branchRanges: readonly MatchRange[]
  isCurrentPage: boolean
  isCurrentWorktree: boolean
  score: number
  qualityClass: PaletteResultQualityClass | null
  rank: PaletteDocumentRank | null
  lastActiveAt?: number | null
  activity: PaletteActivityRank
}

export const BROWSER_PALETTE_QUERY_MAX_BYTES = 2 * 1024

function isBrowserPaletteQueryTooLarge(
  query: string,
  maxBytes = BROWSER_PALETTE_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export { isBlankBrowserUrl }

export function formatBrowserPaletteUrl(url: string): string {
  if (isBlankBrowserUrl(url)) {
    return 'New Tab'
  }
  try {
    const parsed = new URL(url)
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return url
  }
}

// Workspace-relative, so a query naming only an enclosing folder does not match every preview in it.
function browserPageDocumentPath(page: BrowserPage, worktree: Worktree): string | undefined {
  const filePath = page.docLocation?.filePath
  return filePath ? (getRelativePathInsideRoot(filePath, worktree.path) ?? filePath) : undefined
}

/** Ordered to match the row: the document path or formatted URL is shown, the raw URL is a fallback. */
function browserPaletteSecondaryTexts(page: BrowserPage, worktree: Worktree): string[] {
  const documentPath = browserPageDocumentPath(page, worktree)
  return documentPath ? [documentPath] : [formatBrowserPaletteUrl(page.url), page.url]
}

export function buildSearchableBrowserPageDocument(args: {
  page: BrowserPage
  workspace: BrowserWorkspace
  worktree: Worktree
  repoName: string
}): PaletteDocument {
  const locationTexts = browserPaletteSecondaryTexts(args.page, args.worktree)
  return buildPaletteTabDocument({
    id: args.page.id,
    title: args.page.title || locationTexts[0],
    // A folder in a preview's path ranks like its workspace name, as for editor tabs.
    ...(args.page.docLocation?.filePath
      ? { secondaryTexts: [], containerSecondaryTexts: locationTexts }
      : { secondaryTexts: locationTexts }),
    worktreeName: resolveWorktreeDisplayName(args.worktree),
    branch: resolveWorktreeBranchLabel(args.worktree),
    repoName: args.repoName,
    // Why conditional on a label: an unlabeled workspace has nothing the row renders.
    workspaceLabel: args.workspace.label ?? ''
  })
}

function compareEmptyQueryResults(
  a: BrowserPaletteSearchResult,
  b: BrowserPaletteSearchResult
): number {
  if (a.isCurrentPage !== b.isCurrentPage) {
    return a.isCurrentPage ? -1 : 1
  }
  if (a.isCurrentWorktree !== b.isCurrentWorktree) {
    return a.isCurrentWorktree ? -1 : 1
  }
  if (a.score !== b.score) {
    return a.score - b.score
  }
  const secondaryCmp = compareBaseSensitivityLocaleText(a.secondaryText, b.secondaryText)
  if (secondaryCmp !== 0) {
    return secondaryCmp
  }
  return compareBaseSensitivityLocaleText(a.title, b.title)
}

// Empty-query order is deterministic/context-first; use recency only to break equally ranked query hits.
function positionScore(entry: SearchableBrowserPage): number {
  if (entry.isCurrentPage) {
    return entry.worktreeSortIndex * 100 - 4000
  }
  return entry.worktreeSortIndex * 100 - (entry.isCurrentWorktree ? 1000 : 0)
}

function baseResult(
  entry: SearchableBrowserPage,
  context: PaletteSearchContext
): BrowserPaletteSearchResult {
  const documentPath = browserPageDocumentPath(entry.page, entry.worktree)
  const location = documentPath ?? formatBrowserPaletteUrl(entry.page.url)
  const executionHostId = entry.executionHostId ?? entry.worktree.hostId
  const activity = preparePaletteActivity(entry.lastActiveAt, context)
  return {
    ...(executionHostId ? { executionHostId } : {}),
    ...(entry.ownerWindowKey ? { ownerWindowKey: entry.ownerWindowKey } : {}),
    ...(entry.unifiedTabId ? { unifiedTabId: entry.unifiedTabId } : {}),
    paletteIdentity: encodePaletteIdentity([
      'browser-page',
      executionHostId ?? '',
      entry.worktree.id,
      entry.workspace.id,
      entry.page.id
    ]),
    pageId: entry.page.id,
    workspaceId: entry.workspace.id,
    worktreeId: entry.worktree.id,
    title: entry.page.title || location,
    faviconUrl: entry.page.faviconUrl,
    url: entry.page.url,
    ...(documentPath ? { documentPath } : {}),
    secondaryText: location,
    secondaryMatches: [],
    workspaceLabel: entry.workspace.label ?? null,
    repoName: entry.repoName,
    // Why resolve: a cleared display name leaves the raw field undefined at runtime.
    worktreeName: resolveWorktreeDisplayName(entry.worktree),
    branchName: resolveWorktreeBranchLabel(entry.worktree),
    workspaceRanges: NO_RANGES,
    titleRanges: NO_RANGES,
    secondaryRanges: NO_RANGES,
    repoRanges: NO_RANGES,
    worktreeRanges: NO_RANGES,
    branchRanges: NO_RANGES,
    isCurrentPage: entry.isCurrentPage,
    isCurrentWorktree: entry.isCurrentWorktree,
    score: positionScore(entry),
    qualityClass: null,
    rank: null,
    lastActiveAt: activity.timestamp || null,
    activity
  }
}

export function searchBrowserPages(
  entries: readonly SearchableBrowserPage[],
  query: string,
  options: { context?: PaletteSearchContext; fieldMode?: 'all' | 'omnibox' } = {}
): BrowserPaletteSearchResult[] {
  const context = options.context ?? createPaletteSearchContext(Date.now())
  if (isBrowserPaletteQueryTooLarge(query)) {
    return []
  }
  const prepared = preparePaletteTabQuery(query)
  if (!prepared) {
    // Do not treat too many tokens as empty input: that branch lists all entries; reject below instead.
    return query.trim()
      ? []
      : entries.map((entry) => baseResult(entry, context)).sort(compareEmptyQueryResults)
  }

  const results: BrowserPaletteSearchResult[] = []
  for (const entry of entries) {
    const match = matchPaletteTabDocument(entry.document, prepared, {
      isFieldAllowed: options.fieldMode === 'omnibox' ? isOmniboxPaletteTabFieldAllowed : undefined
    })
    if (!match) {
      continue
    }
    const base = baseResult(entry, context)
    const secondaryTexts = browserPaletteSecondaryTexts(entry.page, entry.worktree)
    results.push({
      ...base,
      secondaryText:
        match.secondary !== null ? secondaryTexts[match.secondary.index] : base.secondaryText,
      secondaryMatches: match.secondaryMatches.map((secondary) => ({
        text: secondaryTexts[secondary.index] ?? '',
        ranges: secondary.ranges
      })),
      workspaceRanges: match.workspaceRanges,
      titleRanges: match.titleRanges,
      secondaryRanges: match.secondary?.ranges ?? NO_RANGES,
      repoRanges: match.repoRanges,
      worktreeRanges: match.worktreeRanges,
      branchRanges: match.branchRanges,
      qualityClass: match.qualityClass,
      rank: match.rank
    })
  }

  return results.sort((a, b) =>
    a.rank && b.rank
      ? comparePaletteTabResults(
          {
            rank: a.rank,
            positionScore: a.score,
            identity: a.paletteIdentity,
            activity: a.activity
          },
          {
            rank: b.rank,
            positionScore: b.score,
            identity: b.paletteIdentity,
            activity: b.activity
          }
        )
      : compareEmptyQueryResults(a, b)
  )
}
