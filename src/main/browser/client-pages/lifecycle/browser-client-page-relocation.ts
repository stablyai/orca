import { ORCA_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import { BROWSER_CLIENT_HOST_PAGE_INVENTORY_URL_MAX_LENGTH } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import {
  normalizeBrowserNavigationUrl,
  redactKagiSessionToken
} from '../../../../shared/browser/navigation/browser-url'
import { getBrowserPageIdleDiscard } from '../../guest-lifecycle/browser-page-idle-discard'
import {
  abortClientPageUnloadProbe,
  type ClientPageUnloadProbe
} from './browser-client-page-free-probe'
import type {
  BrowserClientPageMemorySaverHost,
  WakeEntry
} from './browser-client-page-freed-operations'
import {
  awaitWithSignal,
  trackRetiringFreedPage,
  type FreedPage
} from './browser-client-page-freed-record'
import type { BrowserClientRetainedPage } from './browser-client-page-retained-state'

const MAX_URL = BROWSER_CLIENT_HOST_PAGE_INVENTORY_URL_MAX_LENGTH

export function selectFreedPageRenderer(
  deps: Pick<BrowserClientPageMemorySaverHost['dependencies'], 'selectRenderer'>,
  freed: Pick<FreedPage, 'rendererWebContentsId'>,
  targetId?: number
) {
  if (targetId !== undefined) {
    return deps.selectRenderer(targetId)
  }
  if (freed.rendererWebContentsId !== undefined) {
    try {
      return deps.selectRenderer(freed.rendererWebContentsId)
    } catch {
      // Previous window closed; fall back to an active window.
    }
  }
  return deps.selectRenderer()
}
export class BrowserClientPageExecutionTracker {
  private readonly active = new Map<string, { count: number; waiters: Set<() => void> }>()
  isActive = (pageId: string): boolean => this.active.has(pageId)
  enter(pageId: string): void {
    const e = this.active.get(pageId) ?? { count: 0, waiters: new Set<() => void>() }
    e.count += 1
    this.active.set(pageId, e)
  }
  leave(pageId: string): void {
    const e = this.active.get(pageId)
    if (e && --e.count === 0) {
      this.active.delete(pageId)
      e.waiters.forEach((n) => n())
    }
  }
  wait(pageId: string, signal: AbortSignal): Promise<void> {
    const e = this.active.get(pageId)
    if (!e) {
      return Promise.resolve()
    }
    let notify: (() => void) | undefined
    const done = new Promise<void>((r) => e.waiters.add((notify = r)))
    return awaitWithSignal(done, signal).finally(() => notify && e.waiters.delete(notify))
  }
  clear(): void {
    this.active.forEach((e) => {
      const ws = [...e.waiters]
      e.waiters.clear()
      ws.forEach((n) => n())
    })
  }
}
export type WakePlanContext = {
  browserPageId: string
  targetRendererWebContentsId: number | undefined
  retriedAfterWake: boolean
  waking: Map<string, WakeEntry>
  freed: Map<string, FreedPage>
  probing: ReadonlyMap<string, ClientPageUnloadProbe>
  execution: BrowserClientPageExecutionTracker
  host: BrowserClientPageMemorySaverHost
  reopening: Map<string, Promise<void>>
  signal: () => AbortSignal
  remake: (targetId: number | undefined) => Promise<void>
  recreate: (freed: FreedPage, entry: WakeEntry, targetId: number) => Promise<void>
  retryAfterWake: () => Promise<boolean> | null
}
const settleOk = (p: Promise<void>): Promise<boolean> =>
  p.then(
    () => true,
    () => false
  )
const safeUrl = (raw?: string): string | undefined => {
  const norm = raw ? normalizeBrowserNavigationUrl(raw) : null
  return !norm || norm.startsWith('file:') ? undefined : redactKagiSessionToken(norm)
}
export function resolveRelocationUrl(liveRaw?: string, recordedRaw?: string) {
  const live = safeUrl(liveRaw)
  const recorded = safeUrl(recordedRaw)
  // A guest moved before its navigation commits can still report about:blank.
  const chosen =
    (!live || live === ORCA_BROWSER_BLANK_URL) && recorded && recorded !== ORCA_BROWSER_BLANK_URL
      ? recorded
      : (live ?? recorded)
  return !chosen
    ? {}
    : chosen.length <= MAX_URL
      ? { inventoryUrl: chosen }
      : recorded && recorded.length <= MAX_URL
        ? { inventoryUrl: recorded, restoreUrl: chosen }
        : { restoreUrl: chosen }
}
export function startTrackedWakeEntry(
  waking: Map<string, WakeEntry>,
  browserPageId: string,
  needsReopen: boolean,
  targetRendererWebContentsId: number | undefined,
  run: (entry: WakeEntry) => Promise<void>
): WakeEntry {
  const entry: WakeEntry = {
    promise: Promise.resolve(),
    needsReopen,
    reopened: false,
    ...(targetRendererWebContentsId !== undefined ? { targetRendererWebContentsId } : {})
  }
  entry.promise = run(entry).finally(() => {
    if (waking.get(browserPageId) === entry) {
      waking.delete(browserPageId)
    }
  })
  waking.set(browserPageId, entry)
  return entry
}
const isLiveOnTarget = (page: BrowserClientRetainedPage | undefined, targetId: number): boolean =>
  Boolean(page && page.renderer.rendererWebContentsId === targetId && page.renderer.isCurrent())
const canSelect = (host: BrowserClientPageMemorySaverHost, targetId: number): boolean => {
  try {
    host.dependencies.selectRenderer(targetId)
    return true
  } catch {
    return false
  }
}

function commitRelocationFreedPage(
  ctx: WakePlanContext,
  targetId: number
): FreedPage | null | false {
  const { browserPageId: id, host } = ctx
  const page = host.pages.get(id)
  if (isLiveOnTarget(page, targetId)) {
    return null
  }
  if (
    !page ||
    page.retiring ||
    page.reconciling ||
    page.inventory.state !== 'active' ||
    !host.isSettled(id)
  ) {
    return false
  }
  ctx.reopening.delete(id)
  const guestId = page.registration.webContentsId
  const { inventoryUrl, restoreUrl } = resolveRelocationUrl(
    host.dependencies.readGuestUrl?.(guestId),
    page.inventory.currentUrl
  )
  page.releaseAvailabilityWatch?.()
  page.releaseAvailabilityWatch = undefined
  host.pages.delete(id)
  host.dependencies.guestBinding.release(page.registration, 'guest-destroyed')
  const scheduler = getBrowserPageIdleDiscard()
  scheduler.retired(id, guestId)
  void page.lifecycleClaim.whenDestroyed.then(() => scheduler.destroyed(id, guestId))
  // Explicit window transfer replaces the guest directly without Memory Saver's idle-unload guard.
  const freed: FreedPage = {
    inventory: Object.freeze(
      inventoryUrl ? { ...page.inventory, currentUrl: inventoryUrl } : { ...page.inventory }
    ),
    createEvent: page.createEvent,
    ...(restoreUrl ? { restoreUrl } : {}),
    ...(page.metadataRevision ? { metadataRevision: page.metadataRevision } : {}),
    rendererWebContentsId: targetId,
    retiring: host.cleanupPage(page)
  }
  trackRetiringFreedPage(id, freed, ctx.freed, host.failedPages)
  return freed
}
function startRelocation(ctx: WakePlanContext, targetId: number): Promise<boolean> | null {
  const { browserPageId: id, host } = ctx
  if (!canSelect(host, targetId)) {
    return null
  }
  const startNow = (): Promise<boolean> | null => {
    if (ctx.waking.has(id)) {
      return resolveWakePlan(ctx)
    }
    if (ctx.freed.has(id)) {
      return settleOk(ctx.remake(targetId))
    }
    const freed = commitRelocationFreedPage(ctx, targetId)
    return freed
      ? settleOk(
          startTrackedWakeEntry(ctx.waking, id, true, targetId, (e) =>
            ctx.recreate(freed, e, targetId)
          ).promise
        )
      : freed === null
        ? Promise.resolve(true)
        : null
  }
  const busy = () => ctx.probing.has(id) || ctx.execution.isActive(id)
  if (!busy()) {
    return startNow()
  }
  // Drain active commands before inserting into waking so closePage/retirePage cannot deadlock.
  return (async () => {
    const signal = ctx.signal()
    while (!signal.aborted && busy()) {
      await abortClientPageUnloadProbe(ctx.probing, id)
      await ctx.execution.wait(id, signal)
    }
    if (signal.aborted) {
      return false
    }
    host.assertAvailable()
    host.dependencies.selectRenderer(targetId)
    return (await startNow()) ?? false
  })().catch(() => false)
}
export function resolveWakePlan(ctx: WakePlanContext): Promise<boolean> | null {
  const { browserPageId: id, targetRendererWebContentsId: targetId, host } = ctx
  try {
    if (ctx.signal().aborted) {
      return null
    }
    host.assertAvailable()
  } catch {
    return null
  }
  const existingWake = ctx.waking.get(id)
  if (existingWake) {
    if (targetId === undefined || existingWake.targetRendererWebContentsId === targetId) {
      existingWake.needsReopen = true
      return settleOk(existingWake.promise)
    }
    const onTarget = () => isLiveOnTarget(host.pages.get(id), targetId)
    return ctx.retriedAfterWake
      ? existingWake.promise.then(onTarget, () => false)
      : existingWake.promise
          .catch(() => {})
          .then(() => (onTarget() ? true : (ctx.retryAfterWake() ?? false)))
  }
  if (ctx.freed.has(id)) {
    return targetId !== undefined && !canSelect(host, targetId)
      ? null
      : settleOk(ctx.remake(targetId))
  }
  const live = host.pages.get(id)
  if (
    targetId !== undefined &&
    ((live && !isLiveOnTarget(live, targetId)) || (!live && host.creatingPages.has(id)))
  ) {
    return startRelocation(ctx, targetId)
  }
  return ctx.reopening.has(id) ? Promise.resolve(true) : null
}
