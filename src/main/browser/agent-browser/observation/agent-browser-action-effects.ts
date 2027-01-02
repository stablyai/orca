import { redactKagiSessionToken } from '../../../../shared/browser/navigation/browser-url'
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises'
import type { WebContents } from 'electron'
import type { BrowserActionEffects } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type { BrowserPageEvent } from '../../guest-lifecycle/page-activity/browser-page-events'
import { readPageChange } from './agent-browser-snapshot-delta'
import {
  isLoadingMainFrame,
  isWaitingForMainFrameResponse
} from '../commands/agent-browser-navigation-settle'
import { getBrowserPasskeyRequest } from '../../webauthn/browser-passkey-requests'
import { ellipsizeCodeUnits } from '../../../../shared/text/surrogate-safe-text-slice'
import { applyActionAuthEffects, type BrowserAuthNoticeProfile } from './browser-auth-notice'
import { waitForDomQuiet } from './agent-browser-dom-quiet'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

// Settle like ChatGPT's browser: wait for a started navigation, then for a short DOM-quiet window.
const NAVIGATION_START_GRACE_MS = 50
const NAVIGATION_SETTLE_MS = 5_000
const QUIET_BUDGET_MS = 750
const POLL_MS = 50
const TEXT_CHARS = 300
// Long enough that a goto's own url and its settled one compare equal.
const URL_CHARS = 2_000
const LIST_ITEMS = 5

// A navigation can still commit after the action finishes. Headers alone do not mean the new DOM is ready.
const unfinishedLoads = new WeakMap<WebContents, { committed: boolean; clear: () => void }>()

function stillWaitingForDocument(guest: WebContents): boolean {
  const load = unfinishedLoads.get(guest)
  if (!load) {
    return false
  }
  // A 204 can leave the old page loading an iframe without a failure or a stop event.
  if (isLoadingMainFrame(guest) && (load.committed || isWaitingForMainFrameResponse(guest))) {
    return true
  }
  load.clear()
  return false
}

function followUnfinishedLoad(guest: WebContents): void {
  unfinishedLoads.get(guest)?.clear()
  if (!isLoadingMainFrame(guest)) {
    return
  }
  const committed = (): void => {
    load.committed = true
    guest.once('dom-ready', clear)
  }
  const clear = (): void => {
    unfinishedLoads.delete(guest)
    guest.off('did-navigate', committed)
    guest.off('dom-ready', clear)
    guest.off('did-stop-loading', clear)
    guest.off('destroyed', clear)
  }
  const load = { committed: false, clear }
  unfinishedLoads.set(guest, load)
  guest.once('did-navigate', committed)
  guest.once('did-stop-loading', clear)
  guest.once('destroyed', clear)
}

export type ActionEffectsHost = {
  /** The page's current guest; a process swap can replace it during the action. */
  guest: () => WebContents | null
  /** The page's workspace tabs by page id, with each url, or null when the caller may not read it. */
  tabUrls: () => Map<string, string | null>
  loadError: () => string | null
  httpStatus: () => number | null
  authNoticeProfile: () => BrowserAuthNoticeProfile
  /** True while the page may show text the agent must never read; effects then carry no `page`. */
  withholdsPageText: () => Promise<boolean>
  /** False until this helper session has a `snapshot --delta` baseline to diff against. */
  hasDeltaBaseline: () => boolean
  forgetDeltaBaseline: () => void
  snapshotDelta: () => Promise<unknown>
  observePageEvents: (listener: (event: BrowserPageEvent) => void) => () => void
  admit: (webContentsId: number) => void
}

/** Runs an agent action and adds what it caused, settled within NAVIGATION_SETTLE_MS + QUIET_BUDGET_MS. */
export async function runWithActionEffects<T>(
  host: ActionEffectsHost,
  action: () => Promise<T>
): Promise<T> {
  const guest = host.guest()
  if (!guest) {
    return action()
  }
  const start = {
    pendingNavigation: stillWaitingForDocument(guest),
    guestId: guest.id,
    url: guest.getURL(),
    title: guest.getTitle(),
    loadError: host.loadError()
  }
  const startTabs = new Set(host.tabUrls().keys())
  let actionReturned = false
  const watch = watchGuest(guest)
  const events: BrowserPageEvent[] = []
  const unobserve = host.observePageEvents((event) => events.push(event))
  try {
    // Later actions diff against the last reading, which is what the agent saw; a fresh
    // snapshot here would also reissue refs for re-rendered nodes the agent still holds.
    if (!host.hasDeltaBaseline()) {
      if (!start.pendingNavigation) {
        // A pending confirm refuses snapshots; the first reading is then the whole page.
        await host.snapshotDelta().catch(() => undefined)
        // A closing page ends that read inside its teardown: not yet `isDestroyed()`, but navigating it kills the app.
        await nextTurn()
      }
      host.admit(guest.id)
    }
    const result = await action()
    actionReturned = true
    const effects = await settle(host, watch, events, start, startTabs)
    return isPlainRecord(result) ? { ...result, effects: withoutStated(effects, result) } : result
  } catch (error) {
    // A rejected action that left the page in place can reuse the original reading.
    if (
      actionReturned ||
      watch.navigations() > 0 ||
      watch.committedNavigations() > 0 ||
      host.guest()?.id !== start.guestId
    ) {
      host.forgetDeltaBaseline()
    }
    throw error
  } finally {
    if (watch.waitingForCommit()) {
      followUnfinishedLoad(guest)
    }
    watch.stop()
    unobserve()
  }
}

async function settle(
  host: ActionEffectsHost,
  watch: GuestWatch,
  events: BrowserPageEvent[],
  start: {
    pendingNavigation: boolean
    guestId: number
    url: string
    title: string
    loadError: string | null
  },
  startTabs: Set<string>
): Promise<BrowserActionEffects> {
  const navigationDeadline = Date.now() + NAVIGATION_SETTLE_MS
  await delay(NAVIGATION_START_GRACE_MS)
  let loading = !(await watch.navigationSettled(navigationDeadline))
  const quietDeadline = Date.now() + QUIET_BUDGET_MS
  const liveGuest = (): WebContents | null => {
    const guest = host.guest()
    return guest && !guest.isDestroyed() ? guest : null
  }

  const matchRequestedTabs = requestedTabMatcher(host, events, startTabs)
  const waitForRequestedTabs = async (): Promise<void> => {
    while (matchRequestedTabs().some((tab) => !tab.browserPageId) && Date.now() < quietDeadline) {
      await delay(POLL_MS)
    }
  }

  let quiet = false
  const settling = liveGuest()
  const previousLoad = () => start.pendingNavigation && watch.navigations() === 0
  const beforeTabs = watch.navigations()
  if (settling && !loading && !previousLoad()) {
    // A slow tab registration must not eat the page's own quiet window.
    ;[quiet] = await Promise.all([
      waitForDomQuiet(settling, quietDeadline - Date.now()),
      waitForRequestedTabs()
    ])
  } else {
    await waitForRequestedTabs()
  }
  // A script can start a navigation while the new tab registers, even during an earlier load.
  if (watch.navigations() !== beforeTabs) {
    loading = !(await watch.navigationSettled(navigationDeadline))
    const renavigated = liveGuest()
    if (!loading && renavigated) {
      quiet = await waitForDomQuiet(renavigated, QUIET_BUDGET_MS)
    }
  }
  const effects: BrowserActionEffects = { settled: false }
  // The read can wait its turn behind other pages' reads, so the page is described only after it.
  let reply: unknown
  const navigations = watch.navigations()
  // A previous load has no reliable baseline. A replacement guest was never admitted.
  if (!previousLoad() && liveGuest()?.id === start.guestId && !(await host.withholdsPageText())) {
    if (liveGuest()?.id === start.guestId && watch.navigations() === navigations) {
      host.admit(start.guestId)
      // Unread: no `page`, so the agent snapshots.
      reply = await host.snapshotDelta().catch(() => undefined)
    }
    if (watch.navigations() !== navigations) {
      // A navigation began meanwhile: the reading may be of either document, and the quiet is the old one's.
      reply = undefined
      quiet = false
      loading = !(await watch.navigationSettled(navigationDeadline))
    }
  }
  // Registration can replace the guest while settling; a vanished one has nothing left to read.
  const current = liveGuest()
  if (current) {
    host.admit(current.id)
    const url = current.getURL()
    const title = current.getTitle()
    // A route change on the same document still belongs to the current action.
    const lateCommit = previousLoad() && watch.committedNavigations() > 0
    const urlChanged = url !== start.url
    if (!lateCommit && urlChanged) {
      effects.url = clip(redactKagiSessionToken(url), URL_CHARS)
    }
    if (!lateCommit && (urlChanged || title !== start.title)) {
      effects.title = clip(redactKagiSessionToken(title))
    }
    const replaced = current.id !== start.guestId
    const stillLoading =
      loading ||
      (replaced && isLoadingMainFrame(current)) ||
      (previousLoad() && stillWaitingForDocument(current))
    // An unfinished navigation would show the outgoing document; a guest replaced or a page
    // withheld since the read began is not the one read.
    if (!replaced && !stillLoading && !(await host.withholdsPageText())) {
      effects.page = readActionPage(reply, start.pendingNavigation, watch)
    }
    if (stillLoading) {
      effects.loading = true
    }
    effects.settled = !effects.loading && quiet
    const loadError = host.loadError()
    if (loadError && loadError !== start.loadError) {
      effects.loadError = clip(loadError)
    }
    effects.passkeyRequest = getBrowserPasskeyRequest(current.id)
    const crossDocumentNavigated = watch.committedNavigations() > 0 || replaced
    if (!lateCommit && !stillLoading && (crossDocumentNavigated || urlChanged)) {
      await applyActionAuthEffects({
        effects,
        guest: current,
        url,
        httpStatus: host.httpStatus(),
        crossDocumentNavigated,
        urlChanged,
        skipDomProbe: await host.withholdsPageText(),
        profile: host.authNoticeProfile(),
        isCurrentGuest: () => liveGuest()?.id === current.id,
        isStillLoading: () => {
          const latest = liveGuest()
          return latest !== null && isLoadingMainFrame(latest)
        }
      })
    }
  }

  if (effects.page === undefined) {
    // The agent did not see this reading, so the next action must not diff against it.
    host.forgetDeltaBaseline()
  }
  effects.newTabs = firstItems(
    matchRequestedTabs().map((tab) => ({ ...tab, url: clip(redactKagiSessionToken(tab.url)) }))
  )
  addPageEvents(effects, events)
  effects.consoleErrors = firstItems(watch.consoleErrors.map((error) => clip(error)))
  return effects
}

/** Pairs the tabs the page asked for with those that opened; each call knows what the last one found. */
function requestedTabMatcher(
  host: Pick<ActionEffectsHost, 'tabUrls'>,
  events: readonly BrowserPageEvent[],
  startTabs: ReadonlySet<string>
): () => { browserPageId?: string; url: string }[] {
  // A matched tab keeps its id even if it redirects away from the requested url.
  const matchedTabIds = new Map<BrowserPageEvent, string>()
  return () => {
    const requests = events.filter((event) => event.kind === 'tab')
    const claimed = new Set(matchedTabIds.values())
    const opened = [...host.tabUrls()].filter(([id]) => !startTabs.has(id) && !claimed.has(id))
    const unmatched = requests.filter((request) => !matchedTabIds.has(request))
    for (const request of unmatched) {
      const index = opened.findIndex(([, url]) => url === request.url)
      if (index !== -1) {
        matchedTabIds.set(request, opened.splice(index, 1)[0][0])
      }
    }
    // Tabs that redirected before they were seen still pair up when only they are left.
    const leftover = unmatched.filter((request) => !matchedTabIds.has(request))
    if (leftover.length > 0 && leftover.length === opened.length) {
      leftover.forEach((request, index) => matchedTabIds.set(request, opened[index][0]))
    }
    return requests.map((request) => {
      const browserPageId = matchedTabIds.get(request)
      return browserPageId ? { browserPageId, url: request.url } : { url: request.url }
    })
  }
}

function addPageEvents(effects: BrowserActionEffects, events: readonly BrowserPageEvent[]): void {
  effects.popups = firstItems(
    events.flatMap((event) =>
      event.kind === 'popup'
        ? [{ action: event.action, origin: clip(redactKagiSessionToken(event.origin)) }]
        : []
    )
  )
  effects.downloads = firstItems(
    events.flatMap((event) =>
      event.kind === 'download'
        ? [{ filename: clip(event.filename), origin: clip(redactKagiSessionToken(event.origin)) }]
        : []
    )
  )
  const print = events.find((event) => event.kind === 'print')
  if (print) {
    effects.blockedPrint = { origin: clip(redactKagiSessionToken(print.origin)) }
  }
}

function readActionPage(
  reply: unknown,
  pendingNavigation: boolean,
  watch: GuestWatch
): BrowserActionEffects['page'] {
  const page = readPageChange(reply)
  if (!pendingNavigation) {
    return page
  }
  // A superseding navigation can give us the full document, never a reliable delta.
  return watch.committedNavigations() > 0 && page !== 'unchanged' && page?.full ? page : undefined
}

type GuestWatch = {
  consoleErrors: string[]
  /** Main-frame cross-document navigations started so far. */
  navigations: () => number
  /** Main-frame cross-document navigations committed so far. */
  committedNavigations: () => number
  waitingForCommit: () => boolean
  /** Resolves false when a main-frame navigation is still loading at the deadline. */
  navigationSettled: (deadline: number) => Promise<boolean>
  stop: () => void
}

function watchGuest(guest: WebContents): GuestWatch {
  let navigating = false
  let navigations = 0
  let committedNavigations = 0
  let waitingForCommit = false
  let onSettled: (() => void) | null = null
  const consoleErrors: string[] = []
  const finishNavigation = (): void => {
    navigating = false
    onSettled?.()
  }
  const onStart = (details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
    // Busy iframes and same-document route changes never block the settle.
    if (details.isMainFrame && !details.isSameDocument) {
      navigating = true
      waitingForCommit = true
      navigations += 1
    }
  }
  const onCommit = (): void => {
    waitingForCommit = false
    committedNavigations += 1
  }
  const onFail = (
    _event: Electron.Event,
    code: number,
    _description: string,
    _url: string,
    isMainFrame: boolean
  ): void => {
    // ERR_ABORTED is a navigation another one replaced; did-stop-loading ends a real abort.
    if (isMainFrame && code !== -3) {
      finishNavigation()
    }
  }
  const onConsole = (details: Electron.Event<Electron.WebContentsConsoleMessageEventParams>) => {
    if (details.level === 'error' && consoleErrors.length < LIST_ITEMS) {
      consoleErrors.push(details.message)
    }
  }
  guest.on('did-start-navigation', onStart)
  guest.on('did-navigate', onCommit)
  guest.on('dom-ready', finishNavigation)
  // A navigation that turns into a download never reaches dom-ready.
  guest.on('did-stop-loading', finishNavigation)
  guest.on('did-fail-load', onFail)
  guest.on('destroyed', finishNavigation)
  guest.on('console-message', onConsole)
  return {
    consoleErrors,
    navigations: () => navigations,
    committedNavigations: () => committedNavigations,
    waitingForCommit: () => waitingForCommit,
    navigationSettled: (deadline) =>
      new Promise((resolve) => {
        if (!navigating) {
          resolve(true)
          return
        }
        const timer = setTimeout(() => finish(false), Math.max(0, deadline - Date.now()))
        const finish = (settled: boolean): void => {
          clearTimeout(timer)
          onSettled = null
          resolve(settled)
        }
        onSettled = () => finish(true)
      }),
    stop: () => {
      guest.removeListener('did-start-navigation', onStart)
      guest.removeListener('did-navigate', onCommit)
      guest.removeListener('dom-ready', finishNavigation)
      guest.removeListener('did-stop-loading', finishNavigation)
      guest.removeListener('did-fail-load', onFail)
      guest.removeListener('destroyed', finishNavigation)
      guest.removeListener('console-message', onConsole)
    }
  }
}

/** The action's own result already says where the page is; effects repeat only what moved on since. */
function withoutStated(
  effects: BrowserActionEffects,
  result: Record<string, unknown>
): BrowserActionEffects {
  const { url, title, ...rest } = effects
  const urlStated =
    url === undefined || (typeof result.url === 'string' && clip(result.url, URL_CHARS) === url)
  const titleStated =
    title === undefined || (typeof result.title === 'string' && clip(result.title) === title)
  return { ...rest, ...(urlStated ? {} : { url }), ...(urlStated && titleStated ? {} : { title }) }
}

function firstItems<T>(items: T[]): T[] | undefined {
  return items.length > 0 ? items.slice(0, LIST_ITEMS) : undefined
}

function clip(text: string, max = TEXT_CHARS): string {
  return ellipsizeCodeUnits(text, max)
}
