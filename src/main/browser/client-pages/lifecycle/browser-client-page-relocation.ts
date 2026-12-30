import { ORCA_BROWSER_BLANK_URL } from '#shared/browser/browser-blank-page'
import { BROWSER_CLIENT_HOST_PAGE_INVENTORY_URL_MAX_LENGTH as MAX_URL } from '#shared/browser/client-hosting/browser-client-host-protocol'
import {
  normalizeBrowserNavigationUrl as normUrl,
  redactKagiSessionToken as redact
} from '#shared/browser/navigation/browser-url'
import { getBrowserPageIdleDiscard } from '../../guest-lifecycle/browser-page-idle-discard'
import {
  abortClientPageUnloadProbe as abortProbe,
  type ClientPageUnloadProbe
} from './browser-client-page-free-probe'
import type {
  BrowserClientPageMemorySaverHost as SaverHost,
  WakeEntry
} from './browser-client-page-freed-operations'
import {
  awaitWithSignal,
  trackRetiringFreedPage as trackFreed,
  type FreedPage
} from './browser-client-page-freed-record'
import { detachPage, type BrowserClientRetainedPage } from './browser-client-page-retained-state'

export class ExecutionTracker {
  private readonly active = new Map<string, { count: number; waiters: Set<() => void> }>()
  isActive = (id: string): boolean => this.active.has(id)
  enter(id: string): void {
    const e = this.active.get(id) ?? { count: 0, waiters: new Set<() => void>() }
    this.active.set(id, ((e.count += 1), e))
  }
  leave(id: string): void {
    const e = this.active.get(id)
    if (e && --e.count === 0) {
      this.active.delete(id)
      e.waiters.forEach((n) => n())
    }
  }
  wait(id: string, signal: AbortSignal): Promise<void> {
    const e = this.active.get(id)
    if (!e || signal.aborted) {
      return e ? awaitWithSignal(new Promise<void>(() => {}), signal) : Promise.resolve()
    }
    let notify: (() => void) | undefined
    return awaitWithSignal(new Promise<void>((r) => e.waiters.add((notify = r))), signal).finally(
      () => notify && e.waiters.delete(notify)
    )
  }
  clear = (): void => this.active.forEach((e) => (e.waiters.forEach((n) => n()), e.waiters.clear()))
}

export type WakePlanDeps = {
  waking: Map<string, WakeEntry>
  freed: Map<string, FreedPage>
  probing: ReadonlyMap<string, ClientPageUnloadProbe>
  execution: ExecutionTracker
  host: SaverHost
  reopening: Map<string, Promise<void>>
  aborted: () => boolean
  signal: () => AbortSignal
  waitDeferred: (id: string, signal: AbortSignal) => Promise<void>
  remake: (id: string, targetId: number | undefined) => Promise<void>
  recreate: (id: string, freed: FreedPage, entry: WakeEntry, targetId: number) => Promise<void>
}

const settleOk = (p: Promise<void>) => p.then(() => true).catch(() => false)
const safeUrl = (raw?: string): string | undefined => {
  const norm = raw ? normUrl(raw) : null
  return !norm || norm.startsWith('file:') ? undefined : redact(norm)
}
const onTarget = (page: BrowserClientRetainedPage | undefined, targetId: number): boolean =>
  Boolean(page && page.renderer.rendererWebContentsId === targetId && page.renderer.isCurrent())
const matchesGen = (gen: number | undefined, expected: number | undefined): boolean =>
  expected === undefined || gen === expected
const canSelect = (host: SaverHost, id: number): boolean => {
  try {
    return Boolean(host.dependencies.selectRenderer(id))
  } catch {
    return false
  }
}
export function resolveRelocationUrl(liveRaw?: string, recordedRaw?: string, pendingRaw?: string) {
  const [live, recorded, pending] = [safeUrl(liveRaw), safeUrl(recordedRaw), safeUrl(pendingRaw)]
  const fallback = pending ?? recorded
  // A guest moved before its navigation commits can still report about:blank.
  const chosen =
    (!live || live === ORCA_BROWSER_BLANK_URL) && fallback && fallback !== ORCA_BROWSER_BLANK_URL
      ? fallback
      : (live ?? fallback)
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
  id: string,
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
  entry.promise = run(entry).finally(() => waking.get(id) === entry && waking.delete(id))
  return (waking.set(id, entry), entry)
}
const canJoinRestrictedWake = (
  deps: WakePlanDeps,
  existing: WakeEntry,
  id: string,
  targetId?: number,
  expectedGen?: number
): boolean => {
  const live = deps.host.pages.get(id)
  const freed = deps.freed.get(id)
  const gen = live?.generation ?? freed?.inventory.pageHostGeneration
  const assigned = existing.targetRendererWebContentsId ?? freed?.rendererWebContentsId
  return Boolean(
    gen !== undefined &&
    matchesGen(gen, expectedGen) &&
    !deps.host.failedPages.has(id) &&
    !live?.retiring &&
    (!live || targetId === undefined || onTarget(live, targetId)) &&
    (targetId === undefined || assigned === undefined || assigned === targetId)
  )
}

function resolveFreedOrDeferred(
  deps: WakePlanDeps,
  id: string,
  targetId?: number,
  expectedGen?: number,
  retried = false,
  freedOnly = false,
  waited = false
): Promise<boolean> | null {
  const { host } = deps
  const freed = deps.freed.get(id)
  if (freed) {
    const foreign =
      freedOnly &&
      targetId !== undefined &&
      freed.rendererWebContentsId !== undefined &&
      freed.rendererWebContentsId !== targetId
    return !matchesGen(freed.inventory.pageHostGeneration, expectedGen) ||
      (targetId !== undefined && !canSelect(host, targetId)) ||
      (freedOnly && host.failedPages.has(id)) ||
      foreign
      ? null
      : settleOk(deps.remake(id, targetId))
  }
  const deferred = host.deferredPages.get(id)
  if (
    waited ||
    !deferred ||
    !matchesGen(deferred.pageHostGeneration, expectedGen) ||
    (targetId !== undefined && !canSelect(host, targetId))
  ) {
    return null
  }
  return (async () => {
    const signal = deps.signal()
    await deps.waitDeferred(id, signal)
    return signal.aborted
      ? false
      : ((await resolveWakePlan(deps, id, targetId, expectedGen, retried, freedOnly, true)) ??
          false)
  })().catch(() => false)
}

export function resolveWakePlan(
  deps: WakePlanDeps,
  id: string,
  targetId?: number,
  expectedGen?: number,
  retried = false,
  freedOnly = false,
  waitedForDeferred = false
): Promise<boolean> | null {
  const { host } = deps
  try {
    if (deps.aborted()) {
      return null
    }
    host.assertAvailable()
  } catch {
    return null
  }
  const existing = deps.waking.get(id)
  if (existing) {
    if (freedOnly) {
      // Join a compatible wake without mutating a skipReopen command's navigation intent.
      return canJoinRestrictedWake(deps, existing, id, targetId, expectedGen)
        ? settleOk(existing.promise)
        : null
    }
    const gen = host.pages.get(id)?.generation ?? deps.freed.get(id)?.inventory.pageHostGeneration
    if (gen !== undefined && !matchesGen(gen, expectedGen)) {
      return null
    }
    if (targetId === undefined || existing.targetRendererWebContentsId === targetId) {
      existing.needsReopen = true
      return settleOk(existing.promise)
    }
    const done = () =>
      onTarget(host.pages.get(id), targetId) &&
      matchesGen(host.pages.get(id)?.generation, expectedGen)
    return retried
      ? existing.promise.then(done, () => false)
      : existing.promise
          .catch(() => {})
          .then(() =>
            done()
              ? true
              : (resolveWakePlan(deps, id, targetId, expectedGen, true, false, waitedForDeferred) ??
                false)
          )
  }
  const freedOrDeferred = resolveFreedOrDeferred(
    deps,
    id,
    targetId,
    expectedGen,
    retried,
    freedOnly,
    waitedForDeferred
  )
  if (freedOrDeferred || freedOnly || deps.freed.has(id)) {
    return freedOrDeferred
  }
  const live = host.pages.get(id)
  const creating = host.creatingPages.get(id)
  if (
    targetId === undefined ||
    !(
      (live && matchesGen(live.generation, expectedGen) && !onTarget(live, targetId)) ||
      (!live && creating && matchesGen(creating.pageHostGeneration, expectedGen))
    )
  ) {
    return deps.reopening.has(id) && matchesGen(live?.generation, expectedGen)
      ? Promise.resolve(true)
      : null
  }
  if (!canSelect(host, targetId)) {
    return null
  }
  const busy = () => deps.probing.has(id) || deps.execution.isActive(id)
  if (!busy()) {
    const settled = live && !live.retiring && !live.reconciling && live.inventory.state === 'active'
    if (!settled || !host.isSettled(id)) {
      return null
    }
    const pendingUrl = deps.reopening.has(id) ? live.pendingRestoreUrl : undefined
    deps.reopening.delete(id)
    const guestId = live.registration.webContentsId
    const { inventoryUrl, restoreUrl } = resolveRelocationUrl(
      host.dependencies.readGuestUrl?.(guestId),
      live.inventory.currentUrl,
      pendingUrl
    )
    detachPage(host.pages, id, live, host.dependencies.guestBinding)
    const scheduler = getBrowserPageIdleDiscard()
    scheduler.retired(id, guestId)
    void live.lifecycleClaim.whenDestroyed.then(() => scheduler.destroyed(id, guestId))
    // Explicit window transfer replaces the guest directly without Memory Saver's idle-unload guard.
    const next: FreedPage = {
      inventory: Object.freeze(
        inventoryUrl ? { ...live.inventory, currentUrl: inventoryUrl } : { ...live.inventory }
      ),
      createEvent: live.createEvent,
      restoreUrl,
      rendererWebContentsId: targetId,
      retiring: host.cleanupPage(live)
    }
    trackFreed(id, next, deps.freed, host.failedPages)
    return settleOk(
      startTrackedWakeEntry(deps.waking, id, true, targetId, (e) =>
        deps.recreate(id, next, e, targetId)
      ).promise
    )
  }
  // Drain active commands before inserting into waking so closePage/retirePage cannot deadlock.
  return (async () => {
    const signal = deps.signal()
    while (!signal.aborted && busy()) {
      await abortProbe(deps.probing, id)
      await deps.execution.wait(id, signal)
    }
    if (signal.aborted) {
      return false
    }
    host.assertAvailable()
    host.dependencies.selectRenderer(targetId)
    const cur = host.pages.get(id)
    return onTarget(cur, targetId) && matchesGen(cur?.generation, expectedGen)
      ? true
      : ((await resolveWakePlan(deps, id, targetId, expectedGen, retried)) ?? false)
  })().catch(() => false)
}
