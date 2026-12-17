import { ORCA_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import { BROWSER_CLIENT_HOST_PAGE_INVENTORY_URL_MAX_LENGTH as MAX_URL } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import type { BrowserClientPageWakeOutcome } from '../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import {
  normalizeBrowserNavigationUrl as normUrl,
  redactKagiSessionToken as redact
} from '../../../../shared/browser/navigation/browser-url'
import { hasBrowserGuestUnsavedState } from '../../guest-lifecycle/manager/registration/browser-guest-unsaved-state'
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
  trackRetiringFreedPage as trackFreed,
  type FreedPage
} from './browser-client-page-freed-record'
import {
  ExecutionTracker,
  isCleanDirectRelocation,
  probeAndRelocateLivePage
} from './browser-client-page-relocation-guard'
import { detachPage, type BrowserClientRetainedPage } from './browser-client-page-retained-state'

export { ExecutionTracker }

export type WakePlanDeps = {
  waking: Map<string, WakeEntry>
  freed: Map<string, FreedPage>
  probing: Map<string, ClientPageUnloadProbe>
  busy: ExecutionTracker
  execution: ExecutionTracker
  host: SaverHost
  reopening: Map<string, Promise<void>>
  aborted: () => boolean
  signal: () => AbortSignal
  remake: (id: string, targetId: number | undefined) => Promise<void>
  recreate: (id: string, freed: FreedPage, entry: WakeEntry, targetId: number) => Promise<void>
}

export type WakePlanOptions = { force?: boolean; retried?: boolean; commandRetries?: number }

const MAX_COMMAND_RETRIES = 16

const settleWake = (p: Promise<void>): Promise<BrowserClientPageWakeOutcome> =>
  p.then(
    () => 'woken' as const,
    () => 'unavailable' as const
  )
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

function commitRelocation(
  deps: WakePlanDeps,
  id: string,
  live: BrowserClientRetainedPage,
  targetId: number,
  liveUrl: string | undefined,
  pendingUrl: string | undefined
): Promise<BrowserClientPageWakeOutcome> {
  const { host } = deps
  deps.reopening.delete(id)
  const guestId = live.registration.webContentsId
  const { inventoryUrl, restoreUrl } = resolveRelocationUrl(
    liveUrl,
    live.inventory.currentUrl,
    pendingUrl
  )
  detachPage(host.pages, id, live, host.dependencies.guestBinding)
  const scheduler = getBrowserPageIdleDiscard()
  scheduler.retired(id, guestId)
  void live.lifecycleClaim.whenDestroyed.then(() => scheduler.destroyed(id, guestId))
  const next: FreedPage = {
    inventory: Object.freeze(
      inventoryUrl ? { ...live.inventory, currentUrl: inventoryUrl } : { ...live.inventory }
    ),
    createEvent: live.createEvent,
    restoreUrl,
    metadataRevision: live.metadataRevision,
    rendererWebContentsId: targetId,
    retiring: host.cleanupPage(live)
  }
  trackFreed(id, next, deps.freed, host.failedPages)
  return settleWake(
    startTrackedWakeEntry(deps.waking, id, true, targetId, (e) =>
      deps.recreate(id, next, e, targetId)
    ).promise
  )
}

export function resolveWakePlan(
  deps: WakePlanDeps,
  id: string,
  targetId?: number,
  expectedGen?: number,
  options: WakePlanOptions = {}
): Promise<BrowserClientPageWakeOutcome> | null {
  const { host } = deps
  const force = options.force === true
  const retried = options.retried === true
  const commandRetries = options.commandRetries ?? 0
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
    const gen = host.pages.get(id)?.generation ?? deps.freed.get(id)?.inventory.pageHostGeneration
    if (gen !== undefined && !matchesGen(gen, expectedGen)) {
      return null
    }
    if (targetId === undefined || existing.targetRendererWebContentsId === targetId) {
      existing.needsReopen = true
      return settleWake(existing.promise)
    }
    const done = () =>
      onTarget(host.pages.get(id), targetId) &&
      matchesGen(host.pages.get(id)?.generation, expectedGen)
    return retried
      ? existing.promise.then(
          () => (done() ? 'woken' : 'unavailable'),
          () => 'unavailable'
        )
      : existing.promise
          .catch(() => {})
          .then(() =>
            done()
              ? 'woken'
              : (resolveWakePlan(deps, id, targetId, expectedGen, { force, retried: true }) ??
                'unavailable')
          )
  }
  const freed = deps.freed.get(id)
  if (freed) {
    return !matchesGen(freed.inventory.pageHostGeneration, expectedGen) ||
      (targetId !== undefined && !canSelect(host, targetId))
      ? null
      : settleWake(deps.remake(id, targetId))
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
      ? Promise.resolve('woken')
      : null
  }
  if (!canSelect(host, targetId)) {
    return null
  }
  const activeProbe = deps.probing.get(id)
  if (activeProbe?.relocation && activeProbe.relocation.targetId === targetId && !force) {
    return activeProbe.relocation.outcome
  }
  const isBusy = () => deps.probing.has(id) || deps.busy.isActive(id) || deps.execution.isActive(id)
  if (!isBusy()) {
    const settled = live && !live.retiring && !live.reconciling && live.inventory.state === 'active'
    if (!settled || !host.isSettled(id)) {
      return null
    }
    const isReopening = deps.reopening.has(id)
    const pendingUrl = isReopening ? live.pendingRestoreUrl : undefined
    const guestId = live.registration.webContentsId
    const guest = host.dependencies.readGuest?.(guestId)
    const liveUrl =
      guest && !guest.isDestroyed() ? guest.getURL() : host.dependencies.readGuestUrl?.(guestId)
    if (force || !live.renderer.isCurrent() || !guest || guest.isDestroyed()) {
      return commitRelocation(deps, id, live, targetId, liveUrl, pendingUrl)
    }
    // Check unsaved edits/POST even while a slow reopen is still in flight.
    if (hasBrowserGuestUnsavedState(guest)) {
      return Promise.resolve('protected')
    }
    if (isCleanDirectRelocation(guest)) {
      return commitRelocation(deps, id, live, targetId, liveUrl, pendingUrl)
    }
    return probeAndRelocateLivePage({
      id,
      live,
      guest,
      targetId,
      probing: deps.probing,
      signal: deps.signal(),
      isAborted: deps.aborted,
      isCommandBusy: () => deps.busy.isActive(id) || deps.execution.isActive(id),
      canCommit: () =>
        host.pages.get(id) === live &&
        !live.retiring &&
        !live.reconciling &&
        live.inventory.state === 'active' &&
        !deps.busy.isActive(id) &&
        !deps.execution.isActive(id) &&
        host.isSettled(id) &&
        canSelect(host, targetId),
      isOnTarget: () =>
        onTarget(host.pages.get(id), targetId) &&
        matchesGen(host.pages.get(id)?.generation, expectedGen),
      retryAfterCommand: async () => {
        if (commandRetries >= MAX_COMMAND_RETRIES) {
          return 'unavailable'
        }
        const sig = deps.signal()
        while (!sig.aborted && (deps.busy.isActive(id) || deps.execution.isActive(id))) {
          await deps.busy.wait(id, sig).catch(() => {})
          await deps.execution.wait(id, sig).catch(() => {})
        }
        if (sig.aborted) {
          return 'unavailable'
        }
        return (
          (await resolveWakePlan(deps, id, targetId, expectedGen, {
            force,
            retried,
            commandRetries: commandRetries + 1
          })) ?? 'unavailable'
        )
      },
      commit: (url) => commitRelocation(deps, id, live, targetId, url, pendingUrl)
    })
  }
  // Drain active commands before inserting into waking so closePage/retirePage cannot deadlock.
  return (async (): Promise<BrowserClientPageWakeOutcome> => {
    const signal = deps.signal()
    while (!signal.aborted && isBusy()) {
      await abortProbe(deps.probing, id)
      await deps.busy.wait(id, signal)
      await deps.execution.wait(id, signal)
    }
    if (signal.aborted) {
      return 'unavailable'
    }
    host.assertAvailable()
    host.dependencies.selectRenderer(targetId)
    const cur = host.pages.get(id)
    return onTarget(cur, targetId) && matchesGen(cur?.generation, expectedGen)
      ? 'woken'
      : ((await resolveWakePlan(deps, id, targetId, expectedGen, {
          force,
          retried,
          commandRetries
        })) ?? 'unavailable')
  })().catch(() => 'unavailable')
}
