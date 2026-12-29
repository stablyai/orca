import type { RuntimeMobileSessionBrowserTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { BrowserError } from '../../../browser/browser-error'
import {
  applySidecarTabMetaPatch,
  buildSidecarSessionTabs,
  sidecarTabMetaPatch
} from './electron-sidecar-session-tabs'
import {
  rewriteSidecarResult,
  rewriteSidecarTab,
  type ElectronSidecarPage,
  type ElectronSidecarPageMetaPatch,
  type ElectronSidecarTab
} from './electron-sidecar-tab-schemas'

export type { ElectronSidecarPage, ElectronSidecarPageMetaPatch }

const EMPTY_WORKTREE_PAGES: ReadonlySet<ElectronSidecarPage> = new Set()
const EMPTY_PROJECTED_TABS: readonly RuntimeMobileSessionBrowserTab[] = Object.freeze([])

export class ElectronSidecarTabRegistry {
  private readonly pagesByPublicId = new Map<string, ElectronSidecarPage>()
  private readonly pagesBySidecarId = new Map<string, ElectronSidecarPage>()
  private readonly pagesByWorktree = new Map<string | undefined, Set<ElectronSidecarPage>>()
  private readonly activePageIdByWorktree = new Map<string, string>()
  private readonly projectedTabsByWorktree = new Map<
    string,
    readonly RuntimeMobileSessionBrowserTab[]
  >()

  constructor(private readonly onTabsChanged?: () => void) {}

  clear(): void {
    const hadPages = this.pagesByPublicId.size > 0
    this.pagesByPublicId.clear()
    this.pagesBySidecarId.clear()
    this.pagesByWorktree.clear()
    this.activePageIdByWorktree.clear()
    this.projectedTabsByWorktree.clear()
    if (hadPages) {
      this.onTabsChanged?.()
    }
  }

  register(
    sidecarPageId: string,
    requestedPageId: string | undefined,
    worktreeId?: string,
    initial?: ElectronSidecarPageMetaPatch
  ) {
    const page = this.track(
      sidecarPageId,
      requestedPageId || sidecarPageId,
      worktreeId,
      undefined,
      initial
    )
    this.setActive(page)
    return page
  }

  private track(
    sidecarPageId: string,
    publicPageId: string,
    worktreeId?: string,
    openerPublicPageId?: string,
    initial?: ElectronSidecarPageMetaPatch
  ) {
    const previousPublic = this.pagesByPublicId.get(publicPageId)
    if (previousPublic) {
      this.remove(previousPublic)
    }
    const previousSidecar = this.pagesBySidecarId.get(sidecarPageId)
    if (previousSidecar) {
      this.remove(previousSidecar)
    }
    const page: ElectronSidecarPage = {
      publicPageId,
      sidecarPageId,
      worktreeId,
      openerPublicPageId,
      url: initial?.url || 'about:blank',
      title: initial?.title || initial?.url || 'Browser',
      ...(initial?.profileId ? { profileId: initial.profileId } : {}),
      loading: initial?.loading ?? false,
      canGoBack: initial?.canGoBack ?? false,
      canGoForward: initial?.canGoForward ?? false
    }
    this.pagesByPublicId.set(publicPageId, page)
    this.pagesBySidecarId.set(sidecarPageId, page)
    let bucket = this.pagesByWorktree.get(worktreeId)
    if (!bucket) {
      bucket = new Set()
      this.pagesByWorktree.set(worktreeId, bucket)
    }
    bucket.add(page)
    this.projectedTabsByWorktree.delete(worktreeId ?? '')
    this.onTabsChanged?.()
    return page
  }

  /** Returns true only when cached tab metadata changed, avoiding no-op session tab publications. */
  updateMetadata(publicPageId: string, patch: ElectronSidecarPageMetaPatch): boolean {
    const page = this.pagesByPublicId.get(publicPageId)
    if (!page || !applySidecarTabMetaPatch(page, patch)) {
      return false
    }
    this.projectedTabsByWorktree.delete(page.worktreeId ?? '')
    return true
  }

  allPages(): Iterable<ElectronSidecarPage> {
    return this.pagesByPublicId.values()
  }

  pagesForWorktree(worktreeId: string): ReadonlySet<ElectronSidecarPage> {
    return this.pagesByWorktree.get(worktreeId) ?? EMPTY_WORKTREE_PAGES
  }

  hasPagesForWorktree(worktreeId: string): boolean {
    return (this.pagesByWorktree.get(worktreeId)?.size ?? 0) > 0
  }

  hasAnyPages(): boolean {
    return this.pagesByPublicId.size > 0
  }

  /** Returns cached projected rows for one workspace, building only from that workspace's indexed pages. */
  sessionTabsForWorktree(worktreeId: string): readonly RuntimeMobileSessionBrowserTab[] {
    const cached = this.projectedTabsByWorktree.get(worktreeId)
    if (cached !== undefined) {
      return cached
    }
    const pages = this.pagesForWorktree(worktreeId)
    if (pages.size === 0) {
      return EMPTY_PROJECTED_TABS
    }
    const built = Object.freeze(
      buildSidecarSessionTabs(pages, this.activePageId(worktreeId)).map((tab) => Object.freeze(tab))
    )
    this.projectedTabsByWorktree.set(worktreeId, built)
    return built
  }

  activePageId(worktreeId?: string): string | undefined {
    return this.activePageIdByWorktree.get(worktreeId ?? '')
  }

  find(publicPageId: string): ElectronSidecarPage | undefined {
    return this.pagesByPublicId.get(publicPageId)
  }

  require(publicPageId: string, worktreeId?: string): ElectronSidecarPage {
    const page = this.pagesByPublicId.get(publicPageId)
    if (!page || (worktreeId && page.worktreeId !== worktreeId)) {
      throw new BrowserError(
        'browser_tab_not_found',
        `Browser page ${publicPageId} was not found in this worktree.`
      )
    }
    return page
  }

  active(worktreeId?: string): ElectronSidecarPage {
    const publicPageId = this.activePageIdByWorktree.get(worktreeId ?? '')
    const page = publicPageId ? this.pagesByPublicId.get(publicPageId) : undefined
    if (!page) {
      throw new BrowserError('browser_no_tab', 'No browser tab is active in this worktree.')
    }
    return page
  }

  pageAt(worktreeId: string | undefined, index: number): ElectronSidecarPage {
    const pages = worktreeId
      ? [...this.pagesForWorktree(worktreeId)]
      : [...this.pagesByPublicId.values()]
    // Match the sidecar's listing, which puts popups after every tab.
    const page = [
      ...pages.filter((candidate) => !candidate.openerPublicPageId),
      ...pages.filter((candidate) => candidate.openerPublicPageId)
    ][index]
    if (!page) {
      throw new BrowserError('browser_tab_not_found', `Browser tab index ${index} was not found.`)
    }
    return page
  }

  pageForSidecar(sidecarPageId: string): ElectronSidecarPage | undefined {
    return this.pagesBySidecarId.get(sidecarPageId)
  }

  setActive(page: ElectronSidecarPage): void {
    const key = page.worktreeId ?? ''
    if (this.activePageIdByWorktree.get(key) === page.publicPageId) {
      return
    }
    this.activePageIdByWorktree.set(key, page.publicPageId)
    this.projectedTabsByWorktree.delete(key)
  }

  delete(page: ElectronSidecarPage): void {
    if (this.remove(page)) {
      this.onTabsChanged?.()
    }
  }

  private remove(page: ElectronSidecarPage): boolean {
    if (this.pagesByPublicId.get(page.publicPageId) !== page) {
      return false
    }
    this.pagesByPublicId.delete(page.publicPageId)
    this.pagesBySidecarId.delete(page.sidecarPageId)
    const bucket = this.pagesByWorktree.get(page.worktreeId)
    if (bucket?.delete(page) && bucket.size === 0) {
      this.pagesByWorktree.delete(page.worktreeId)
    }
    const key = page.worktreeId ?? ''
    this.projectedTabsByWorktree.delete(key)
    if (this.activePageIdByWorktree.get(key) === page.publicPageId) {
      const opener = page.openerPublicPageId
        ? this.pagesByPublicId.get(page.openerPublicPageId)
        : undefined
      const replacement = opener ?? this.pagesByWorktree.get(page.worktreeId)?.values().next().value
      if (replacement) {
        this.activePageIdByWorktree.set(key, replacement.publicPageId)
      } else {
        this.activePageIdByWorktree.delete(key)
      }
    }
    return true
  }

  publicPageId(sidecarPageId: string): string {
    return this.pagesBySidecarId.get(sidecarPageId)?.publicPageId ?? sidecarPageId
  }

  reconcileTabs(
    tabs: ElectronSidecarTab[],
    worktreeId?: string,
    callbacks?: {
      onRemoved?: (page: ElectronSidecarPage) => void
      onChangedWorktree?: (worktreeId: string) => void
    }
  ): ElectronSidecarTab[] {
    const liveSidecarPageIds = new Set(tabs.map((tab) => tab.browserPageId))
    for (const page of this.pagesByPublicId.values()) {
      if (!liveSidecarPageIds.has(page.sidecarPageId)) {
        this.delete(page)
        callbacks?.onRemoved?.(page)
      }
    }
    const changedWorktrees = new Set<string>()
    const result = tabs
      .flatMap((tab) => {
        const existing = this.pagesBySidecarId.get(tab.browserPageId)
        const page = existing ?? this.adoptListedPage(tab, worktreeId)
        if (!page) {
          return []
        }
        const metaChanged = this.updateMetadata(page.publicPageId, sidecarTabMetaPatch(tab))
        const activeChanged =
          tab.active === true && this.activePageId(page.worktreeId) !== page.publicPageId
        if (tab.active === true) {
          this.setActive(page)
        }
        if (page.worktreeId && (!existing || metaChanged || activeChanged)) {
          changedWorktrees.add(page.worktreeId)
        }
        if (worktreeId && page.worktreeId !== worktreeId) {
          return []
        }
        if (!worktreeId) {
          return [rewriteSidecarTab(tab, this.unscopedListLookup)]
        }
        const activePageId = this.activePageId(worktreeId)
        return [
          rewriteSidecarTab(tab, {
            ...this.rewriteLookup,
            projectedActive: (_sidecarPageId, reported) =>
              reported === undefined ? undefined : activePageId === page.publicPageId
          })
        ]
      })
      .map((tab, index) => ({ ...tab, index }))
    for (const id of changedWorktrees) {
      callbacks?.onChangedWorktree?.(id)
    }
    return result
  }

  // A popup joins its opener's workspace without taking focus; other unknown pages need an unscoped listing.
  private adoptListedPage(
    tab: ElectronSidecarTab,
    worktreeId: string | undefined
  ): ElectronSidecarPage | undefined {
    const opener = tab.openerBrowserPageId
      ? this.pagesBySidecarId.get(tab.openerBrowserPageId)
      : undefined
    if (opener) {
      return this.track(
        tab.browserPageId,
        tab.browserPageId,
        opener.worktreeId,
        opener.publicPageId
      )
    }
    return worktreeId ? undefined : this.register(tab.browserPageId, undefined, undefined)
  }

  rewriteResult(result: unknown): unknown {
    return rewriteSidecarResult(result, this.rewriteLookup)
  }

  // The sidecar has no workspace catalog, so a reply's worktreeId is null and its active flag is global.
  // Scope and per-workspace active state live on the pages registered here.
  private readonly rewriteLookup = {
    publicPageId: (sidecarPageId: string) => this.publicPageId(sidecarPageId),
    projectedWorktreeId: (
      sidecarPageId: string | undefined,
      reported: string | null | undefined
    ): string | null => {
      const page = sidecarPageId ? this.pagesBySidecarId.get(sidecarPageId) : undefined
      return page ? (page.worktreeId ?? null) : (reported ?? null)
    },
    projectedActive: (
      sidecarPageId: string,
      reported: boolean | undefined
    ): boolean | undefined => {
      if (reported !== false) {
        return reported
      }
      const page = this.pagesBySidecarId.get(sidecarPageId)
      return page?.worktreeId && this.activePageId(page.worktreeId) === page.publicPageId
        ? true
        : reported
    }
  }

  // Unscoped listings keep the sidecar's single global active flag, matching desktop's global route.
  private readonly unscopedListLookup = {
    publicPageId: this.rewriteLookup.publicPageId,
    projectedWorktreeId: this.rewriteLookup.projectedWorktreeId
  }
}
