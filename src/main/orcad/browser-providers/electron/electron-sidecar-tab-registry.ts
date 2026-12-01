import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { BrowserError } from '../../../browser/browser-error'

const CertificateFailure = lazyZodSchema(() =>
  z.object({ browserPageId: z.string() }).passthrough().nullable().optional()
)
export const ElectronSidecarTabSchema = lazyZodSchema(() =>
  z
    .object({
      browserPageId: z.string(),
      index: z.number().optional(),
      active: z.boolean().optional(),
      certificateFailure: CertificateFailure,
      openerBrowserPageId: z.string().optional(),
      worktreeId: z.string().nullable().optional()
    })
    .passthrough()
)
const ElectronSidecarResult = lazyZodSchema(() =>
  z
    .object({
      browserPageId: z.string().optional(),
      sourceBrowserPageId: z.string().optional(),
      tab: ElectronSidecarTabSchema.optional(),
      worktreeId: z.string().nullable().optional()
    })
    .passthrough()
)

type ElectronSidecarTab = z.infer<typeof ElectronSidecarTabSchema>

export type ElectronSidecarPage = {
  publicPageId: string
  sidecarPageId: string
  worktreeId?: string
  /** Set on a popup window: the page that opened it, where the agent returns when it closes. */
  openerPublicPageId?: string
}

export class ElectronSidecarTabRegistry {
  private readonly pagesByPublicId = new Map<string, ElectronSidecarPage>()
  private readonly pagesBySidecarId = new Map<string, ElectronSidecarPage>()
  private readonly activePageIdByWorktree = new Map<string, string>()

  clear(): void {
    this.pagesByPublicId.clear()
    this.pagesBySidecarId.clear()
    this.activePageIdByWorktree.clear()
  }

  register(sidecarPageId: string, requestedPageId: string | undefined, worktreeId?: string) {
    const page = this.track(sidecarPageId, requestedPageId || sidecarPageId, worktreeId)
    this.setActive(page)
    return page
  }

  private track(
    sidecarPageId: string,
    publicPageId: string,
    worktreeId?: string,
    openerPublicPageId?: string
  ) {
    const page = { publicPageId, sidecarPageId, worktreeId, openerPublicPageId }
    this.pagesByPublicId.set(publicPageId, page)
    this.pagesBySidecarId.set(sidecarPageId, page)
    return page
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
    const pages = [...this.pagesByPublicId.values()].filter(
      (candidate) => !worktreeId || candidate.worktreeId === worktreeId
    )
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
    this.activePageIdByWorktree.set(page.worktreeId ?? '', page.publicPageId)
  }

  delete(page: ElectronSidecarPage): void {
    this.pagesByPublicId.delete(page.publicPageId)
    this.pagesBySidecarId.delete(page.sidecarPageId)
    const key = page.worktreeId ?? ''
    if (this.activePageIdByWorktree.get(key) === page.publicPageId) {
      const opener = page.openerPublicPageId
        ? this.pagesByPublicId.get(page.openerPublicPageId)
        : undefined
      const replacement =
        opener ??
        [...this.pagesByPublicId.values()].find(
          (candidate) => candidate.worktreeId === page.worktreeId
        )
      if (replacement) {
        this.activePageIdByWorktree.set(key, replacement.publicPageId)
      } else {
        this.activePageIdByWorktree.delete(key)
      }
    }
  }

  publicPageId(sidecarPageId: string): string {
    return this.pagesBySidecarId.get(sidecarPageId)?.publicPageId ?? sidecarPageId
  }

  reconcileTabs(tabs: ElectronSidecarTab[], worktreeId?: string): ElectronSidecarTab[] {
    const liveSidecarPageIds = new Set(tabs.map((tab) => tab.browserPageId))
    for (const page of this.pagesByPublicId.values()) {
      if (!liveSidecarPageIds.has(page.sidecarPageId)) {
        this.delete(page)
      }
    }
    return tabs
      .flatMap((tab) => {
        const page =
          this.pagesBySidecarId.get(tab.browserPageId) ?? this.adoptListedPage(tab, worktreeId)
        if (!page || (worktreeId && page.worktreeId !== worktreeId)) {
          return []
        }
        if (tab.active === true) {
          this.setActive(page)
        }
        return [this.rewriteTab(tab)]
      })
      .map((tab, index) => ({ ...tab, index }))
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

  rewriteResult<T>(result: T): T {
    const parsed = ElectronSidecarResult.safeParse(result)
    if (!parsed.success) {
      return result
    }
    const rewritten = { ...parsed.data }
    if ('worktreeId' in rewritten) {
      rewritten.worktreeId = this.projectedWorktreeId(rewritten.browserPageId, rewritten.worktreeId)
    }
    if (rewritten.browserPageId) {
      rewritten.browserPageId = this.publicPageId(rewritten.browserPageId)
    }
    if (rewritten.sourceBrowserPageId) {
      rewritten.sourceBrowserPageId = this.publicPageId(rewritten.sourceBrowserPageId)
    }
    if (rewritten.tab) {
      rewritten.tab = this.rewriteTab(rewritten.tab)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema is passthrough, so a parsed value keeps T's shape; only page-id strings are swapped.
    return rewritten as T
  }

  private rewriteTab(tab: ElectronSidecarTab): ElectronSidecarTab {
    return {
      ...tab,
      browserPageId: this.publicPageId(tab.browserPageId),
      worktreeId: this.projectedWorktreeId(tab.browserPageId, tab.worktreeId),
      ...(tab.openerBrowserPageId
        ? { openerBrowserPageId: this.publicPageId(tab.openerBrowserPageId) }
        : {}),
      ...(tab.certificateFailure
        ? {
            certificateFailure: {
              ...tab.certificateFailure,
              browserPageId: this.publicPageId(tab.certificateFailure.browserPageId)
            }
          }
        : {})
    }
  }

  // The sidecar has no workspace catalog, so a reply's worktreeId is null. Scope lives on the page registered here.
  private projectedWorktreeId(
    sidecarPageId: string | undefined,
    reported: string | null | undefined
  ): string | null {
    const page = sidecarPageId ? this.pagesBySidecarId.get(sidecarPageId) : undefined
    return page ? (page.worktreeId ?? null) : (reported ?? null)
  }
}
