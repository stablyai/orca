import type { BrowserClientHostCommandEvent } from '#shared/browser/client-hosting/browser-client-host-protocol'
import { canFreeBrowserGuest } from '../../guest-lifecycle/browser-guest-freeing'
import { canAttemptBrowserGuestUnload } from '../../guest-lifecycle/navigation/browser-guest-unload-policy'
import {
  abortAllClientPageUnloadProbes,
  abortClientPageUnloadProbe,
  probeAndFreeBrowserClientPage,
  type ClientPageUnloadProbe
} from './browser-client-page-free-probe'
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
  createFallbackReopen,
  recreateFreedBrowserClientPage,
  settleFreedPageCommand,
  type BrowserClientPageMemorySaverHost,
  type WakeEntry
} from './browser-client-page-freed-operations'
import type { BrowserClientPageMemoryOwner } from './browser-client-page-memory-registry'
import {
  ExecutionTracker,
  resolveWakePlan,
  startTrackedWakeEntry
} from './browser-client-page-relocation'
import { startFreedPageReopen } from './browser-client-page-reopen'
import type { BrowserClientRetainedPage } from './browser-client-page-retained-state'

/**
 * Memory Saver for This-device pages: a hidden page's guest is retired on this desktop while the
 * server keeps its page, and the next view or server command remakes it under the same page id
 * and generation at the address it was on.
 */
export class BrowserClientPageMemorySaver implements BrowserClientPageMemoryOwner {
  readonly freed: Map<string, FreedPage>
  readonly dropping = new Map<string, FreedPage>()
  private readonly waking = new Map<string, WakeEntry>()
  private readonly probing = new Map<string, ClientPageUnloadProbe>()
  private readonly reopening = new Map<string, Promise<void>>()
  private readonly deferredWaiters = new Map<string, PromiseWithResolvers<void>>()
  private readonly busy = new Map<string, number>()
  private readonly execution = new ExecutionTracker()
  private readonly lifetime = new AbortController()
  private wakeEpoch = new AbortController()

  constructor(
    private readonly host: BrowserClientPageMemorySaverHost & { changed?: (page: string) => void }
  ) {
    this.freed = hostedPageMap(host.changed)
  }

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
    this.settleDeferred(browserPageId)
  }
  settleDeferred(id?: string): void {
    for (const key of id === undefined ? [...this.deferredWaiters.keys()] : [id]) {
      void (this.deferredWaiters.get(key)?.resolve(), this.deferredWaiters.delete(key))
    }
  }

  cancelWakes(): void {
    this.wakeEpoch.abort()
    this.settleDeferred()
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

  canFree(browserPageId: string, guest: Electron.WebContents, checking = false): boolean {
    const page = this.host.pages.get(browserPageId)
    return Boolean(
      page &&
      page.registration.webContentsId === guest.id &&
      !page.retiring &&
      !page.reconciling &&
      page.inventory.state === 'active' &&
      !this.busy.has(browserPageId) &&
      (checking || (!this.probing.has(browserPageId) && canAttemptBrowserGuestUnload(guest))) &&
      this.host.isSettled(browserPageId) &&
      canFreeBrowserGuest(guest)
    )
  }

  async free(
    browserPageId: string,
    guest: Electron.WebContents,
    admitted: () => boolean
  ): Promise<boolean> {
    const page = this.host.pages.get(browserPageId)
    if (!page || !this.canFree(browserPageId, guest)) {
      return false
    }
    return probeAndFreeBrowserClientPage({
      browserPageId,
      page,
      guest,
      host: this.host,
      freedPages: this.freed,
      probing: this.probing,
      lifetimeSignal: this.lifetime.signal,
      canClose: () => admitted() && this.canFree(browserPageId, guest, true)
    })
  }

  wake(id: string, targetId?: number, expectedGen?: number, freedOnly = false) {
    return resolveWakePlan(
      {
        waking: this.waking,
        freed: this.freed,
        probing: this.probing,
        execution: this.execution,
        host: this.host,
        reopening: this.reopening,
        aborted: () => this.lifetime.signal.aborted || this.wakeEpoch.signal.aborted,
        signal: () => AbortSignal.any([this.lifetime.signal, this.wakeEpoch.signal]),
        waitDeferred: (p, s) => this.waitDeferred(p, s),
        remake: (p, t) => this.remake(p, { targetId: t }).promise,
        recreate: (p, f, e, t) => this.recreate(p, f, e, t)
      },
      id,
      targetId,
      expectedGen,
      false,
      freedOnly
    )
  }

  async executeCommand<T>(
    event: BrowserClientHostCommandEvent,
    signal: AbortSignal,
    execute: () => Promise<T>
  ): Promise<T | undefined> {
    const pageId = event.browserPageId
    this.busy.set(pageId, (this.busy.get(pageId) ?? 0) + 1)
    let entered = false
    try {
      await abortClientPageUnloadProbe(this.probing, pageId)
      await this.waitWaking(pageId, signal)
      assertBrowserClientPageCommandNotAborted(signal)
      this.execution.enter(pageId)
      entered = true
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
      if (entered) {
        this.execution.leave(pageId)
      }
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

  private waitWaking(id: string, signal?: AbortSignal): Promise<void> {
    return waitWakingMap(this.waking, id, signal)
  }

  async retire(browserPageId: string, pageHostGeneration: number): Promise<boolean | null> {
    await abortClientPageUnloadProbe(this.probing, browserPageId)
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
    this.settleDeferred()
    const retirings = [...this.freed.values(), ...this.dropping.values()].map((f) => f.retiring)
    this.freed.clear()
    this.dropping.clear()
    this.reopening.clear()
    this.execution.clear()
    retirings.push(...abortAllClientPageUnloadProbes(this.probing))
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

  private remake(id: string, opts?: { skipReopen?: boolean; targetId?: number }): WakeEntry {
    const existing = this.waking.get(id)
    if (existing) {
      if (!opts?.skipReopen) {
        existing.needsReopen = true
      }
      return existing
    }
    const freed = this.freed.get(id)
    if (!freed) {
      return { promise: Promise.resolve(), needsReopen: false, reopened: true }
    }
    return startTrackedWakeEntry(this.waking, id, !opts?.skipReopen, opts?.targetId, (e) =>
      this.recreate(id, freed, e, opts?.targetId)
    )
  }

  private async recreate(
    browserPageId: string,
    freed: FreedPage,
    entry: WakeEntry,
    targetRendererWebContentsId?: number
  ): Promise<void> {
    const page = await recreateFreedBrowserClientPage({
      ...this.host,
      browserPageId,
      freed,
      freedPages: this.freed,
      authority: this.host.authority(),
      signal: AbortSignal.any([this.lifetime.signal, this.wakeEpoch.signal]),
      targetRendererWebContentsId,
      // A command that brings its own address needs the usual blank document to run in.
      restoresHistory: entry.needsReopen && freed.history !== undefined
    })
    entry.published = { page, freed }
    if (entry.needsReopen && !entry.reopened) {
      entry.reopened = true
      entry.reopen = this.reopen(browserPageId, page, freed)
    }
  }

  private reopen(id: string, page: BrowserClientRetainedPage, freed: FreedPage) {
    return startFreedPageReopen({
      ...this.host,
      browserPageId: id,
      page,
      freed,
      freedPages: this.freed,
      reopening: this.reopening
    })
  }

  private waitDeferred(id: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted || !this.host.deferredPages.has(id)) {
      return Promise.resolve()
    }
    const w = this.deferredWaiters.get(id) ?? Promise.withResolvers<void>()
    return (this.deferredWaiters.set(id, w), awaitWithSignal(w.promise, signal))
  }

  private async awaitReopen(browserPageId: string, signal: AbortSignal): Promise<void> {
    const nav = this.reopening.get(browserPageId)
    if (nav) {
      await awaitWithSignal(nav, signal)
    }
  }
}

// Observe both live and freed keys, including changes outside command dispatch.
export function hostedPageMap<T>(changed?: (page: string) => void): Map<string, T> {
  if (!changed) {
    return new Map()
  }
  return new (class extends Map<string, T> {
    override set(key: string, value: T) {
      const added = !this.has(key)
      super.set(key, value)
      if (added) {
        changed?.(key)
      }
      return this
    }
    override delete(key: string) {
      if (!super.delete(key)) {
        return false
      }
      changed?.(key)
      return true
    }
    override clear() {
      for (const key of this.keys()) {
        this.delete(key)
      }
    }
  })()
}
