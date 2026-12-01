import type { BrowserClientHostCommandEvent } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import {
  browserGuestShowsFormPost,
  canFreeBrowserGuest
} from '../../guest-lifecycle/browser-guest-freeing'
import { attemptBrowserGuestUnload } from '../../guest-lifecycle/navigation/browser-guest-unload-policy'
import { BROWSER_CLIENT_HOST_PAGE_INVENTORY_URL_MAX_LENGTH } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { assertBrowserClientPageCommandNotAborted } from '../execution/browser-client-page-command-admission'
import { assertBrowserClientPageAdmission } from './browser-client-page-admission'
import {
  awaitWithSignal,
  canSkipFreedReopen,
  canTakeReopenOwnership,
  createFreedPageFromRestore,
  dropFreedPage,
  settleAllWakes,
  waitWakingMap,
  type FreedPage
} from './browser-client-page-freed-record'
import {
  commitFreedLivePage,
  createFallbackReopen,
  recreateFreedBrowserClientPage,
  settleFreedPageCommand,
  startFreedPageReopen,
  type BrowserClientPageMemorySaverHost,
  type WakeEntry
} from './browser-client-page-freed-operations'
import type { BrowserClientPageMemoryOwner } from './browser-client-page-memory-registry'
import type { BrowserClientRetainedPage } from './browser-client-page-retained-state'

export type { FreedPage }

/**
 * Memory Saver for This-device pages: a hidden page's guest is retired on this desktop while the
 * server keeps its page, and the next view or server command remakes it under the same page id
 * and generation at the address it was on.
 */
export class BrowserClientPageMemorySaver implements BrowserClientPageMemoryOwner {
  readonly freed = new Map<string, FreedPage>()
  readonly dropping = new Map<string, FreedPage>()
  private readonly waking = new Map<string, WakeEntry>()
  private readonly reopening = new Map<string, Promise<void>>()
  private readonly busy = new Map<string, number>()
  private readonly probing = new Set<string>()
  private readonly lifetime = new AbortController()
  private wakeEpoch = new AbortController()

  constructor(private readonly host: BrowserClientPageMemorySaverHost) {}

  restoreAsFreed(event: BrowserClientHostCommandEvent, signal: AbortSignal): void {
    const entry = createFreedPageFromRestore(event)
    assertBrowserClientPageCommandNotAborted(signal)
    this.host.assertAvailable()
    const { pages, creatingPages, deferredPages, failedPages } = this.host
    assertBrowserClientPageAdmission(
      [pages, creatingPages, deferredPages, failedPages, this.freed, this.dropping],
      this.host.maxPages(),
      event.browserPageId
    )
    this.freed.set(event.browserPageId, entry)
  }

  admitDeferred(browserPageId: string, entry: FreedPage): void {
    this.freed.set(browserPageId, entry)
  }

  cancelWakes(): void {
    this.wakeEpoch.abort()
  }

  resumeWakes(): void {
    if (!this.lifetime.signal.aborted) {
      this.wakeEpoch = new AbortController()
    }
  }

  whenWakesSettled(): Promise<void> {
    return settleAllWakes(this.waking)
  }

  ownsGuest(browserPageId: string, guestId: number): boolean {
    return this.host.pages.get(browserPageId)?.registration.webContentsId === guestId
  }

  canFree(browserPageId: string, guest: Electron.WebContents): boolean {
    const page = this.host.pages.get(browserPageId)
    return Boolean(
      page &&
      page.registration.webContentsId === guest.id &&
      !page.retiring &&
      !page.reconciling &&
      page.inventory.state === 'active' &&
      !this.busy.has(browserPageId) &&
      !this.probing.has(browserPageId) &&
      this.host.isSettled(browserPageId) &&
      canFreeBrowserGuest(guest)
    )
  }

  async free(browserPageId: string, guest: Electron.WebContents): Promise<boolean> {
    const page = this.host.pages.get(browserPageId)
    if (!page || !this.canFree(browserPageId, guest)) {
      return false
    }
    const currentUrl = guest.getURL()
    if (
      browserGuestShowsFormPost(guest) ||
      !currentUrl ||
      currentUrl.length > BROWSER_CLIENT_HOST_PAGE_INVENTORY_URL_MAX_LENGTH
    ) {
      return false
    }
    this.probing.add(browserPageId)
    let committed = false
    try {
      const result = await attemptBrowserGuestUnload(guest, () => {
        if (this.host.pages.get(browserPageId) !== page || page.retiring || page.reconciling) {
          return
        }
        committed = commitFreedLivePage({
          browserPageId,
          page,
          guest,
          currentUrl,
          pages: this.host.pages,
          freedPages: this.freed,
          failedPages: this.host.failedPages,
          dependencies: this.host.dependencies,
          cleanupPage: (target) => this.host.cleanupPage(target)
        })
      })
      return result === 'unloaded' && committed
    } finally {
      this.probing.delete(browserPageId)
    }
  }

  wake(browserPageId: string): Promise<boolean> | null {
    if (this.lifetime.signal.aborted || this.wakeEpoch.signal.aborted) {
      return null
    }
    try {
      this.host.assertAvailable()
    } catch {
      return null
    }
    if (this.freed.has(browserPageId) || this.waking.has(browserPageId)) {
      return this.remake(browserPageId).promise.then(
        () => true,
        () => false
      )
    }
    if (this.reopening.has(browserPageId)) {
      return Promise.resolve(true)
    }
    return null
  }

  async executeCommand<T>(
    event: BrowserClientHostCommandEvent,
    signal: AbortSignal,
    execute: () => Promise<T>
  ): Promise<T | undefined> {
    const pageId = event.browserPageId
    this.busy.set(pageId, (this.busy.get(pageId) ?? 0) + 1)
    try {
      await this.waitWaking(pageId, signal)
      assertBrowserClientPageCommandNotAborted(signal)
      const freed = this.freed.get(pageId)
      let fallbackReopen: (() => void) | undefined
      if (!freed) {
        if (canTakeReopenOwnership(this.host.pages.get(pageId)?.inventory, event)) {
          this.reopening.delete(pageId)
        } else if (event.command.type === 'automation' && !canSkipFreedReopen(event)) {
          await this.awaitReopen(pageId, signal)
        }
      } else {
        const settled = await settleFreedPageCommand({
          event,
          signal,
          freed,
          freedPages: this.freed,
          hasBindReplacement: Boolean(this.host.dependencies.guestBinding.bindReplacement),
          assertAvailable: () => this.host.assertAvailable(),
          isWaking: (id) => this.waking.has(id),
          waitWaking: (id, cmdSignal) => this.waitWaking(id, cmdSignal),
          drop: (id) => dropFreedPage(id, this.freed, this.dropping, this.host.failedPages),
          remakeForCommand: (id, cmdSignal, skipReopen) =>
            this.remakeForCommand(id, cmdSignal, skipReopen)
        })
        if (settled.kind === 'handled') {
          return undefined
        }
        fallbackReopen = settled.fallbackReopen
      }
      try {
        return await execute()
      } catch (error) {
        fallbackReopen?.()
        throw error
      }
    } finally {
      const next = (this.busy.get(pageId) ?? 1) - 1
      if (next > 0) {
        this.busy.set(pageId, next)
      } else {
        this.busy.delete(pageId)
      }
    }
  }

  holds(browserPageId: string): boolean {
    return this.freed.has(browserPageId) || this.waking.has(browserPageId)
  }

  private waitWaking(browserPageId: string, signal?: AbortSignal): Promise<void> {
    return waitWakingMap(this.waking, browserPageId, signal)
  }

  async retire(browserPageId: string, pageHostGeneration: number): Promise<boolean | null> {
    await this.waitWaking(browserPageId)
    const freed = this.freed.get(browserPageId)
    if (!freed) {
      return null
    }
    if (freed.inventory.pageHostGeneration !== pageHostGeneration) {
      return false
    }
    await dropFreedPage(browserPageId, this.freed, this.dropping, this.host.failedPages)
    return true
  }

  async close(): Promise<void> {
    this.lifetime.abort()
    this.wakeEpoch.abort()
    const retirings = [...this.freed.values(), ...this.dropping.values()].map(
      (freed) => freed.retiring
    )
    this.freed.clear()
    this.dropping.clear()
    this.reopening.clear()
    await Promise.allSettled([this.whenWakesSettled(), ...retirings])
  }

  private async remakeForCommand(
    browserPageId: string,
    signal: AbortSignal,
    skipReopen: boolean
  ): Promise<(() => void) | undefined> {
    const entry = this.remake(browserPageId, { skipReopen })
    const fallback = skipReopen
      ? createFallbackReopen(browserPageId, entry, this.host.pages, (page, freed) =>
          this.reopen(browserPageId, page, freed)
        )
      : undefined
    try {
      await awaitWithSignal(entry.promise, signal)
      if (skipReopen) {
        this.reopening.delete(browserPageId)
        entry.reopened = false
      } else if (entry.reopen) {
        await awaitWithSignal(entry.reopen, signal)
      }
    } catch (error) {
      fallback?.()
      throw error
    }
    return fallback
  }

  private remake(browserPageId: string, options?: { skipReopen?: boolean }): WakeEntry {
    const existing = this.waking.get(browserPageId)
    if (existing) {
      if (!options?.skipReopen) {
        existing.needsReopen = true
      }
      return existing
    }
    const freed = this.freed.get(browserPageId)
    if (!freed) {
      return { promise: Promise.resolve(), needsReopen: false, reopened: true }
    }
    const entry: WakeEntry = {
      promise: Promise.resolve(),
      needsReopen: !options?.skipReopen,
      reopened: false
    }
    entry.promise = this.recreate(browserPageId, freed, entry).finally(() => {
      if (this.waking.get(browserPageId) === entry) {
        this.waking.delete(browserPageId)
      }
    })
    this.waking.set(browserPageId, entry)
    return entry
  }

  private async recreate(browserPageId: string, freed: FreedPage, entry: WakeEntry): Promise<void> {
    const { pages, failedPages, dependencies } = this.host
    const page = await recreateFreedBrowserClientPage({
      browserPageId,
      freed,
      freedPages: this.freed,
      pages,
      failedPages,
      dependencies,
      authority: this.host.authority(),
      signal: AbortSignal.any([this.lifetime.signal, this.wakeEpoch.signal]),
      assertAvailable: () => this.host.assertAvailable(),
      retireSupersededExecutionHostPages: (r) => this.host.retireSupersededExecutionHostPages(r)
    })
    entry.published = { page, freed }
    if (entry.needsReopen && !entry.reopened) {
      entry.reopened = true
      entry.reopen = this.reopen(browserPageId, page, freed)
    }
  }

  private reopen(
    browserPageId: string,
    page: BrowserClientRetainedPage,
    freed: FreedPage
  ): Promise<void> | undefined {
    return startFreedPageReopen({
      browserPageId,
      page,
      freed,
      pages: this.host.pages,
      freedPages: this.freed,
      failedPages: this.host.failedPages,
      reopening: this.reopening,
      dependencies: this.host.dependencies,
      cleanupPage: (target) => this.host.cleanupPage(target)
    })
  }

  private async awaitReopen(browserPageId: string, signal: AbortSignal): Promise<void> {
    const nav = this.reopening.get(browserPageId)
    if (nav) {
      await awaitWithSignal(nav, signal)
    }
  }
}
