import type {
  BrowserPage,
  BrowserPageDocLocation,
  BrowserWorkspace
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { browserPageDocLocationsEqual } from '../../../../../../shared/browser/workspaces/browser-page-doc-location'
import '../../../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../../shared/browser/browser-blank-page'
import { getBrowserDisplayTitle } from '../../../../../../shared/browser/browser-display-title'
import { redactKagiSessionToken } from '../../../../../../shared/browser/navigation/browser-url'
import { isDocPreviewUrl } from '../../../../../../shared/document-preview/doc-preview-scheme'
import { basename } from '@/lib/path'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { translate } from '@/i18n/i18n'

export function normalizeUrl(url: string): string {
  const trimmed = url.trim()
  if (trimmed.length === 0) {
    return 'about:blank'
  }
  // Why: redact at this single URL sink so the Kagi bearer token can't reach BrowserPage.url, which is persisted to disk.
  return redactKagiSessionToken(trimmed)
}

export function normalizeBrowserTitle(
  title: string | null | undefined,
  url: string,
  docLocation?: BrowserPageDocLocation | null
): string {
  title = title ? redactKagiSessionToken(title) : title
  if (docLocation) {
    // Document blank URLs cannot supply titles; use file fallback. Reject grant-URL title echoes: persisted/mirrored titles would retain expired read authority.
    if (!title || isDocPreviewUrl(title)) {
      return basename(docLocation.filePath) || docLocation.filePath
    }
    return title
  }
  return getBrowserDisplayTitle(title, url)
}

export function buildBrowserPage(
  workspaceId: string,
  worktreeId: string,
  url: string,
  title?: string,
  browserRuntimeEnvironmentId?: string | null,
  browserPageId?: string,
  docLocation?: BrowserPageDocLocation
): BrowserPage {
  // Override grant URLs at page creation: persistence/mobile/history/address bar read this sink and cannot use another process’s expired grant.
  const normalizedUrl = docLocation ? ORCA_BROWSER_BLANK_URL : normalizeUrl(url)
  return {
    id: browserPageId ?? createBrowserUuid(),
    workspaceId,
    worktreeId,
    url: normalizedUrl,
    title: normalizeBrowserTitle(title, normalizedUrl, docLocation),
    // Only live guests report loading; restored/background pages stay cold until mount admission starts their guest.
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: Date.now(),
    ...(browserRuntimeEnvironmentId !== undefined ? { browserRuntimeEnvironmentId } : {}),
    ...(docLocation ? { docLocation } : {})
  }
}

export function buildWorkspaceFromPage(
  id: string,
  worktreeId: string,
  page: BrowserPage,
  pageIds: string[],
  sessionProfileId?: string | null,
  sessionPartition?: string | null
): BrowserWorkspace {
  return {
    id,
    worktreeId,
    sessionProfileId: sessionProfileId ?? null,
    sessionPartition: sessionPartition ?? null,
    activePageId: page.id,
    pageIds,
    url: page.url,
    title: page.title,
    loading: page.loading,
    faviconUrl: page.faviconUrl,
    canGoBack: page.canGoBack,
    canGoForward: page.canGoForward,
    loadError: page.loadError,
    createdAt: page.createdAt,
    docLocation: page.docLocation ?? null
  }
}

export function mirrorWorkspaceFromActivePage(
  workspace: BrowserWorkspace,
  pages: BrowserPage[]
): BrowserWorkspace {
  const pageIds =
    workspace.pageIds?.length === pages.length &&
    pages.every((page, index) => page.id === workspace.pageIds?.[index])
      ? workspace.pageIds
      : pages.map((page) => page.id)
  const activePage = pages.find((page) => page.id === workspace.activePageId) ?? null
  if (!activePage) {
    return {
      ...workspace,
      activePageId: null,
      pageIds,
      url: 'about:blank',
      title: translate('auto.store.slices.browser.08fc23631d', 'Browser'),
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      docLocation: null
    }
  }
  return {
    ...workspace,
    activePageId: activePage.id,
    pageIds,
    url: activePage.url,
    title: activePage.title,
    loading: activePage.loading,
    faviconUrl: activePage.faviconUrl,
    canGoBack: activePage.canGoBack,
    canGoForward: activePage.canGoForward,
    loadError: activePage.loadError,
    docLocation: activePage.docLocation ?? null
  }
}

export function browserWorkspaceMirrorFieldsEqual(
  workspace: BrowserWorkspace,
  mirrored: BrowserWorkspace
): boolean {
  const workspacePageIds = workspace.pageIds ?? []
  const mirroredPageIds = mirrored.pageIds ?? []
  return (
    workspace.activePageId === mirrored.activePageId &&
    (workspacePageIds === mirroredPageIds ||
      (workspacePageIds.length === mirroredPageIds.length &&
        workspacePageIds.every((pageId, index) => pageId === mirroredPageIds[index]))) &&
    workspace.url === mirrored.url &&
    workspace.title === mirrored.title &&
    workspace.loading === mirrored.loading &&
    workspace.faviconUrl === mirrored.faviconUrl &&
    workspace.canGoBack === mirrored.canGoBack &&
    workspace.canGoForward === mirrored.canGoForward &&
    workspace.loadError === mirrored.loadError &&
    browserPageDocLocationsEqual(workspace.docLocation ?? null, mirrored.docLocation ?? null)
  )
}

const browserWorkspaceByIdCache = new WeakMap<
  Record<string, BrowserWorkspace[]>,
  Map<string, BrowserWorkspace>
>()
const browserPageByIdCache = new WeakMap<Record<string, BrowserPage[]>, Map<string, BrowserPage>>()

/** A caller-allocated page id must name no tab or page yet: a reused one would alias that page. */
export function assertBrowserPageIdUnused(
  state: {
    browserTabsByWorktree: Record<string, BrowserWorkspace[]>
    browserPagesByWorkspace: Record<string, BrowserPage[]>
  },
  browserPageId: string | undefined
): void {
  if (
    browserPageId &&
    (findWorkspace(state.browserTabsByWorktree, browserPageId) ||
      findPage(state.browserPagesByWorkspace, browserPageId))
  ) {
    throw new Error(`Browser page ${browserPageId} already exists`)
  }
}

export function findWorkspace(
  browserTabsByWorktree: Record<string, BrowserWorkspace[]>,
  workspaceId: string
): BrowserWorkspace | null {
  const cached = browserWorkspaceByIdCache.get(browserTabsByWorktree)
  if (cached) {
    return cached.get(workspaceId) ?? null
  }
  const workspaceById = new Map<string, BrowserWorkspace>()
  for (const workspaces of Object.values(browserTabsByWorktree)) {
    for (const workspace of workspaces) {
      workspaceById.set(workspace.id, workspace)
    }
  }
  browserWorkspaceByIdCache.set(browserTabsByWorktree, workspaceById)
  return workspaceById.get(workspaceId) ?? null
}

export function findPage(
  browserPagesByWorkspace: Record<string, BrowserPage[]>,
  pageId: string
): BrowserPage | null {
  const cached = browserPageByIdCache.get(browserPagesByWorkspace)
  if (cached) {
    return cached.get(pageId) ?? null
  }
  const pageById = new Map<string, BrowserPage>()
  for (const pages of Object.values(browserPagesByWorkspace)) {
    for (const page of pages) {
      pageById.set(page.id, page)
    }
  }
  browserPageByIdCache.set(browserPagesByWorkspace, pageById)
  return pageById.get(pageId) ?? null
}
