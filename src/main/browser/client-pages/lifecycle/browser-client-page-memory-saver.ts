import type { BrowserClientHostCommandEvent } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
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
  startFreedPageReopen,
  type BrowserClientPageMemorySaverHost,
  type WakeEntry
} from './browser-client-page-freed-operations'
import type { BrowserClientPageMemoryOwner } from './browser-client-page-memory-registry'
import {
  ExecutionTracker,
  resolveWakePlan,
  startTrackedWakeEntry
} from './browser-client-page-relocation'
import {
  cancelClientPageRelocationInProbes,
  hasProtectedClientPageInHost,
  hasSyncProtectedClientPageInHost
} from './browser-client-page-relocation-guard'
import type { BrowserClientRetainedPage } from './browser-client-page-retained-state'

/**
 * Memory Saver for This-device pages: a hidden page's guest is retired on this desktop while the
 * server keeps its page, and the next view or server command remakes it under the same page id
 * and generation at the address it was on.
 */
export class BrowserClientPageMemorySaver implements BrowserClientPageMemoryOwner {
  readonly freed = new Map<string, FreedPage>()
  readonly dropping = new Map<string, FreedPage>()
  private readonly waking = new Map<string, WakeEntry>()
  private readonly probing = new Map<string, ClientPageUnloadProbe>()
  private readonly reopening = new Map<string, Promise<void>>()
  private readonly busy = new ExecutionTracker()
  private readonly execution = new ExecutionTracker()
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

  admitDeferred = (id: string, entry: FreedPage): void => void this.freed.set(id, entry)
  cancelWakes = (): void => this.wakeEpoch.abort()
  resumeWakes = (): void => {
    if (!this.lifetime.signal.aborted) {
      this.wakeEpoch = new AbortController()
    }
  }
  whenWakesSettled = (): Promise<void> => settleAllWakes(this.waking)
  ownsGuest = (id: string, guestId: number): boolean =>
    this.host.pages.get(id)?.registration.webContentsId === guestId

  canFree(browserPageId: string, guest: Electron.WebContents, checking = false): boolean {
    const page = this.host.pages.get(browserPageId)
    return Boolean(
      page &&
      page.registration.webContentsId === guest.id &&
      !page.retiring &&
      !page.reconciling &&
      page.inventory.state === 'active' &&
      !this.busy.isActive(browserPageId) &&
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

  cancelRelocationFromSource = (id: string, sourceId: number): void =>
    cancelClientPageRelocationInProbes(this.probing, id, sourceId)
  hasSyncProtectedPageInRenderer = (rendererId: number, pageIds?: readonly string[]): boolean =>
    hasSyncProtectedClientPageInHost(
      this.host.pages,
      this.host.dependencies.readGuest,
      rendererId,
      pageIds
    )
  hasProtectedPageInRenderer = (
    rendererId: number,
    pageIds?: readonly string[],
    signal?: AbortSignal
  ) =>
    hasProtectedClientPageInHost(
      this.host.pages,
      this.host.dependencies.readGuest,
      rendererId,
      pageIds,
      signal
    )
  wake(id: string, targetId?: number, expectedGen?: number, opts?: { force?: boolean }) {
    return resolveWakePlan(
      {
        waking: this.waking,
        freed: this.freed,
        probing: this.probing,
        busy: this.busy,
        execution: this.execution,
        host: this.host,
        reopening: this.reopening,
        aborted: () => this.lifetime.signal.aborted || this.wakeEpoch.signal.aborted,
        signal: () => AbortSignal.any([this.lifetime.signal, this.wakeEpoch.signal]),
        remake: (p, t) => this.remake(p, { targetId: t }).promise,
        recreate: (p, f, e, t) => this.recreate(p, f, e, t)
      },
      id,
      targetId,
      expectedGen,
      opts
    )
  }

  async executeCommand<T>(
    event: BrowserClientHostCommandEvent,
    signal: AbortSignal,
    execute: () => Promise<T>
  ): Promise<T | undefined> {
    const pageId = event.browserPageId
    this.busy.enter(pageId)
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
      this.busy.leave(pageId)
    }
  }

  holds = (id: string): boolean => this.freed.has(id) || this.waking.has(id)
  private waitWaking = (id: string, signal?: AbortSignal): Promise<void> =>
    waitWakingMap(this.waking, id, signal)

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
    const retirings = [...this.freed.values(), ...this.dropping.values()].map((f) => f.retiring)
    this.freed.clear()
    this.dropping.clear()
    this.reopening.clear()
    this.busy.clear()
    this.execution.clear()
    retirings.push(...abortAllClientPageUnloadProbes(this.probing))
    await Promise.allSettled([this.whenWakesSettled(), ...retirings])
  }

  private async remakeForCommand(id: string, signal: AbortSignal, skipReopen: boolean) {
    const entry = this.remake(id, { skipReopen })
    const fallback = skipReopen
      ? createFallbackReopen(id, entry, this.host.pages, (p, f) => this.reopen(id, p, f))
      : undefined
    try {
      await awaitWithSignal(entry.promise, signal)
      if (skipReopen) {
        this.reopening.delete(id)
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
      existing.needsReopen ||= !opts?.skipReopen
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

  private async recreate(id: string, freed: FreedPage, entry: WakeEntry, targetId?: number) {
    const page = await recreateFreedBrowserClientPage({
      ...this.host,
      browserPageId: id,
      freed,
      freedPages: this.freed,
      authority: this.host.authority(),
      signal: AbortSignal.any([this.lifetime.signal, this.wakeEpoch.signal]),
      targetRendererWebContentsId: targetId
    })
    entry.published = { page, freed }
    if (entry.needsReopen && !entry.reopened) {
      entry.reopened = true
      entry.reopen = this.reopen(id, page, freed)
    }
  }

  private reopen = (id: string, page: BrowserClientRetainedPage, freed: FreedPage) =>
    startFreedPageReopen({
      ...this.host,
      browserPageId: id,
      page,
      freed,
      freedPages: this.freed,
      reopening: this.reopening
    })
  private awaitReopen = async (id: string, signal: AbortSignal): Promise<void> => {
    const nav = this.reopening.get(id)
    if (nav) {
      await awaitWithSignal(nav, signal)
    }
  }
}
