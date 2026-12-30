import type { RemoteBrowserPageHandle } from '../../../store/slices/browser/browser-slice-contract'
import { isClientHostedBrowserPageHandle } from '../../../store/slices/browser/hosts/browser-host-state'
import type { BrowserClientHostPlacementPreference } from '#shared/browser/client-hosting/browser-client-host-placement'
import { RESTORED_BROWSER_CLIENT_HOST_ID } from '#shared/browser/client-hosting/runtime-browser-placement'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { RUNTIME_IDLE_STOPPED_ERROR_CODE } from '#shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import { readBrowserClientHostId } from './browser-client-host-identity'

type RestoredBrowserHandleSource = {
  // Optional: reachability can be observed before the browser slice has any handles to offer.
  remoteBrowserPageHandlesByPageId?: Record<string, RemoteBrowserPageHandle>
  runtimeStatusByEnvironmentId?: ReadonlyMap<string, RuntimeEnvironmentStatus>
}

type Pref = BrowserClientHostPlacementPreference
type Prep = { p: Promise<void>; k: string | null; pref: Pref; h?: unknown }
// Coalesce only in-flight attempts; early unreachable hydration must retry. Adoption spends restored markers to end retries.
const preparingPromises = new Map<string, Prep>()
// Restart must bypass preparation aimed at the dead runtime; coalescing loses the only authority-change signal until timeout.
const environmentIdsAwaitingRepreparation = new Map<string, BrowserClientHostPlacementPreference>()
const dropPrep = (id: string, p: Promise<void>) =>
  void (preparingPromises.get(id)?.p === p && preparingPromises.delete(id))
const retryAsked = (id: string, t: Promise<void>) => (dropPrep(id, t), reclaimBrowserClientHost(id))
const contactKeyOf = (s: RestoredBrowserHandleSource, id: string): string | null => {
  const e = s.runtimeStatusByEnvironmentId?.get(id)
  return e?.status ? `${e.connectionGeneration}:${e.hostContactEpoch}:${e.status.runtimeId}` : null
}

/** What a reclaim reads again on every attempt: this window's handles, and whether the host answers. */
export type BrowserClientHostReclaimSource = {
  readState(): RestoredBrowserHandleSource
  /** A host out of contact is left alone: its return is a contact edge, which reclaims by itself. */
  isInContact(environmentId: string): boolean
}

const RECLAIM_RETRY_BASE_MS = 2_000
const RECLAIM_RETRY_MAX_MS = 60_000
// A host lost again this soon after it came back did not really come back: keep backing off.
const RECLAIM_STABLE_MS = 30_000
let reclaimSource: BrowserClientHostReclaimSource | null = null
type ReclaimTimer = ReturnType<typeof setTimeout>
// Per environment: failed attempts so far, the wait before the next (`timer`), or the window after hosting came back (`hosted`).
const reclaimRetries = new Map<
  string,
  { attempts: number; timer?: ReclaimTimer; hosted?: ReclaimTimer }
>()
const adoptionChecks = new Set<string>()
// A loss reported while a preparation is in flight may be of the host that preparation is about to return.
const lostWhilePreparing = new Set<string>()
// An adopted page asked for hosting during a preparation that may yet answer without a host.
const askedWhilePreparing = new Set<string>()

/** A host that fails while the link stays up has no contact edge to bring it back. Main says when one is lost, and a failed reclaim is tried again, backing off to a minute, until the pages are hosted, closed or out of contact (#70299). */
export function installBrowserClientHostReclaim(
  source: BrowserClientHostReclaimSource
): () => void {
  reclaimSource = source
  const stop = window.api?.runtimeEnvironments?.onBrowserClientHostLost?.(({ environmentId }) => {
    void reclaimBrowserClientHost(environmentId, true)
  })
  return () => {
    stop?.()
    reclaimSource = null
    askedWhilePreparing.clear()
    for (const environmentId of reclaimRetries.keys()) {
      forgetReclaim(environmentId)
    }
    lostWhilePreparing.clear()
  }
}

type HandleSource = RestoredBrowserHandleSource
export const reclaimBrowserClientHostOnFirstContact = (s: HandleSource, id: string) =>
  void (hostsPageHere(s, id) && reclaimBrowserClientHostForAdoptedPage(id))

/** The server lists a page on this desktop's host id; after a relaunch nothing here hosts it until asked, so ask now. */
export function reclaimBrowserClientHostForAdoptedPage(environmentId: string): void {
  const readViewer = window.api?.runtimeEnvironments?.browserClientHostViewer
  if (!reclaimSource || !readViewer || adoptionChecks.has(environmentId)) {
    return
  }
  adoptionChecks.add(environmentId)
  const done = () => adoptionChecks.delete(environmentId)
  void readViewer(environmentId).then(
    (v) => (done(), v === null ? reclaimBrowserClientHost(environmentId) : undefined),
    (e) => (
      done(),
      preparingPromises.has(environmentId)
        ? askedWhilePreparing.add(environmentId)
        : retryReclaimAfterFailure(environmentId, e)
    )
  )
}

async function reclaimBrowserClientHost(environmentId: string, lost = false): Promise<void> {
  const source = reclaimSource
  const pending = reclaimRetries.get(environmentId)
  if (!source) {
    return
  }
  if (preparingPromises.has(environmentId)) {
    // Only a reported loss can be of the host that preparation returns; any other ask waits for its answer.
    ;(lost ? lostWhilePreparing : askedWhilePreparing).add(environmentId)
    return
  }
  if (pending?.timer) {
    return
  }
  if (pending?.hosted) {
    // Only a loss this soon after coming back needs the backoff; any other ask was just answered.
    if (lost) {
      retryReclaimAfterFailure(environmentId, undefined)
    }
    return
  }
  const state = source.readState()
  if (!hostsPageHere(state, environmentId) || !source.isInContact(environmentId)) {
    forgetReclaim(environmentId)
    return
  }
  // Only a reclaim leaves a record, so the preparations of a healthy host arm no timer.
  if (!pending) {
    reclaimRetries.set(environmentId, { attempts: 0 })
  }
  const pref = hasOwnClientHostedPage(state, environmentId) ? 'client' : 'auto'
  await prepareBrowserClientHost(environmentId, pref, false, state)
}

function retryReclaimAfterFailure(environmentId: string, error: unknown): void {
  const source = reclaimSource
  const pending = reclaimRetries.get(environmentId)
  if (!source || pending?.timer) {
    void (!source && forgetReclaim(environmentId))
    return
  }
  if (
    // A WSL host stopped idle stays down until a person asks for it.
    hasRuntimeRpcErrorCode(error, RUNTIME_IDLE_STOPPED_ERROR_CODE) ||
    !hostsPageHere(source.readState(), environmentId) ||
    !source.isInContact(environmentId)
  ) {
    forgetReclaim(environmentId)
    return
  }
  clearTimeout(pending?.hosted)
  const attempts = (pending?.attempts ?? 0) + 1
  const timer = setTimeout(
    () => {
      reclaimRetries.set(environmentId, { attempts })
      void reclaimBrowserClientHost(environmentId)
    },
    Math.min(RECLAIM_RETRY_BASE_MS * 2 ** (attempts - 1), RECLAIM_RETRY_MAX_MS)
  )
  reclaimRetries.set(environmentId, { attempts, timer })
}

/** Hosting came back: keep the count for a while in case it drops again at once, then forget the environment. */
function noteReclaimHosted(environmentId: string): void {
  const attempts = reclaimRetries.get(environmentId)?.attempts ?? 0
  forgetReclaim(environmentId)
  if (!reclaimSource) {
    return
  }
  const entry = {
    attempts,
    hosted: setTimeout(() => {
      if (reclaimRetries.get(environmentId) === entry) {
        reclaimRetries.delete(environmentId)
      }
    }, RECLAIM_STABLE_MS)
  }
  reclaimRetries.set(environmentId, entry)
}

function forgetReclaim(environmentId: string): void {
  const pending = reclaimRetries.get(environmentId)
  clearTimeout(pending?.timer)
  clearTimeout(pending?.hosted)
  reclaimRetries.delete(environmentId)
}

/** Start lazy desktop browser hosting for restored client-hosted environments so runtime attach can recover retained pages. Repeated reachability calls are idempotent; skip environments after adoption spends their markers. */
export async function ensureBrowserClientHostsForRestoredPages(
  state: RestoredBrowserHandleSource
): Promise<void> {
  for (const environmentId of restoredClientHostEnvironmentIds(state)) {
    // Pages this desktop hosted stay here whatever Settings › Browser says for new pages.
    await prepareBrowserClientHost(
      environmentId,
      hasOwnClientHostedPage(state, environmentId) ? 'client' : 'auto',
      // A busy 'auto' attempt must not swallow this desktop's own pages.
      true
    )
  }
}

/** Reclaim hosting on runtime restart/contact return. replaceAuthority preserves live guests and inventories them to new authority; past lease grace, fresh hosting lets runtime re-place destroyed guests at last URLs. Nothing else observes these recovery edges. */
export async function ensureBrowserClientHostOnRuntimeContact(
  state: RestoredBrowserHandleSource,
  environmentId: string
): Promise<void> {
  const key = contactKeyOf(state, environmentId)
  const h = state.remoteBrowserPageHandlesByPageId
  const cur = key && preparingPromises.get(environmentId)
  if (cur && cur.k === key && (cur.pref === 'client' || cur.h === h)) {
    return cur.p
  }
  if (!hasLiveClientHostedPage(state, environmentId)) {
    return
  }
  const ownPage = hasOwnClientHostedPage(state, environmentId)
  if (ownPage || hostsPageHere(state, environmentId)) {
    const attempts = reclaimRetries.get(environmentId)?.attempts ?? 0
    void (forgetReclaim(environmentId), reclaimRetries.set(environmentId, { attempts }))
  }
  // Why re-prepare: an in-flight preparation began before this contact, so it may have failed.
  await prepareBrowserClientHost(environmentId, ownPage ? 'client' : 'auto', true, state)
}

async function prepareBrowserClientHost(
  envId: string,
  preference: Pref,
  repreparesWhenBusy = false,
  source?: RestoredBrowserHandleSource
): Promise<void> {
  const k = source ? contactKeyOf(source, envId) : null
  const h = source?.remoteBrowserPageHandlesByPageId
  const cur = preparingPromises.get(envId)
  if (cur) {
    if (repreparesWhenBusy) {
      const [same, awaiting] = [Boolean(k && cur.k === k), environmentIdsAwaitingRepreparation]
      const up = !same || (cur.pref !== 'client' && preference === 'client')
      void (up && awaiting.get(envId) !== 'client' && awaiting.set(envId, preference))
      Object.assign(cur, { k, h, pref: awaiting.get(envId) ?? (same ? cur.pref : preference) })
    }
    return cur.p
  }
  const { promise, resolve } = Promise.withResolvers<void>()
  preparingPromises.set(envId, { p: promise, k, pref: preference, h })
  try {
    await runPrepareBrowserClientHost(envId, preference, promise)
  } finally {
    void (dropPrep(envId, promise), resolve())
  }
}

async function runPrepareBrowserClientHost(
  environmentId: string,
  preference: BrowserClientHostPlacementPreference,
  token: Promise<void>
): Promise<void> {
  let failure: { error: unknown } | null = null
  let hosting = false
  try {
    // Registry reuses live leases and reserves no page state; this only claims hosting duty.
    const placement = await window.api.runtimeEnvironments.prepareBrowserClientHostPlacement({
      selector: environmentId,
      preference,
      // While recovering, an unanswered probe is a failure to retry, not a server placement.
      ...(reclaimRetries.has(environmentId) ? { requireStatus: true } : {})
    })
    hosting = placement.kind === 'client'
    if (!hosting) {
      // Outside a reclaim an unanswered probe answers server placement; log failed relaunch recovery explicitly.
      console.warn(
        '[restored-client-hosted-browser] no client host for restored pages; preparation answered',
        placement.kind,
        'for',
        environmentId
      )
    }
  } catch (error) {
    failure = { error }
    // Contain failures in hydration/status updates or lose saving/unrelated state. Unhosted pages remain recoverable.
    console.warn(
      '[restored-client-hosted-browser] failed to start the browser client host for',
      environmentId,
      error
    )
  }
  const lost = lostWhilePreparing.delete(environmentId)
  const asked = askedWhilePreparing.delete(environmentId)
  const awaitingPreference = environmentIdsAwaitingRepreparation.get(environmentId)
  if (awaitingPreference) {
    environmentIdsAwaitingRepreparation.delete(environmentId)
    // The queued preparation inherits what this one owed: a loss makes it a reclaim, an ask waits on.
    if (lost && reclaimSource && !reclaimRetries.has(environmentId)) {
      reclaimRetries.set(environmentId, { attempts: 0 })
    }
    if (asked) {
      askedWhilePreparing.add(environmentId)
    }
    await runPrepareBrowserClientHost(environmentId, awaitingPreference, token)
  } else if (failure || lost) {
    retryReclaimAfterFailure(environmentId, failure?.error)
  } else if (reclaimRetries.has(environmentId)) {
    // A server placement is main's decision (the Browser setting), not a host that came back: nothing to settle or retry.
    if (hosting) {
      noteReclaimHosted(environmentId)
    } else {
      forgetReclaim(environmentId)
      void (asked && preference !== 'client' && (await retryAsked(environmentId, token)))
    }
  } else if (asked && !hosting) {
    await retryAsked(environmentId, token)
  }
}

function hasLiveClientHostedPage(
  state: RestoredBrowserHandleSource,
  environmentId: string
): boolean {
  return Object.values(state.remoteBrowserPageHandlesByPageId ?? {}).some(
    (handle) => handle.environmentId === environmentId && isClientHostedBrowserPageHandle(handle)
  )
}

/** Pages this desktop itself placed here; a server's snapshot alone can't override the setting. */
function hasOwnClientHostedPage(
  state: RestoredBrowserHandleSource,
  environmentId: string
): boolean {
  return Object.values(state.remoteBrowserPageHandlesByPageId ?? {}).some(
    (handle) =>
      handle.environmentId === environmentId &&
      (handle.stagedClientHosted === true || handle.placedHere === true)
  )
}

const hostedHereCache = new WeakMap<object, { hostId: string | null; envIds: Set<string> }>()
/** Pages that are dead until this desktop hosts again: on its own host id, or staged or restored and not placed yet. */
function hostsPageHere(state: RestoredBrowserHandleSource, environmentId: string): boolean {
  const handles = state.remoteBrowserPageHandlesByPageId
  const hostId = handles ? readBrowserClientHostId() : null
  let cached = handles && hostedHereCache.get(handles)
  if (handles && (!cached || cached.hostId !== hostId)) {
    const envIds = new Set<string>()
    for (const h of Object.values(handles)) {
      const id = h.placement?.kind === 'client' ? h.placement.browserHostClientId : null
      const own = !id || id === hostId || id === RESTORED_BROWSER_CLIENT_HOST_ID
      void (own && isClientHostedBrowserPageHandle(h) && envIds.add(h.environmentId))
    }
    hostedHereCache.set(handles, (cached = { hostId, envIds }))
  }
  return Boolean(cached?.envIds.has(environmentId))
}

function restoredClientHostEnvironmentIds(state: RestoredBrowserHandleSource): string[] {
  const environmentIds = new Set<string>()
  for (const handle of Object.values(state.remoteBrowserPageHandlesByPageId ?? {})) {
    if (handle.restoredClientHosted === true) {
      environmentIds.add(handle.environmentId)
    }
  }
  return [...environmentIds]
}
