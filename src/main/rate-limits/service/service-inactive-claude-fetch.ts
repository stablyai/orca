import { delayUnlessAborted } from '#shared/concurrency/abort-aware-delay'
import type { ProviderRateLimits as Limits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import type { InactiveClaudeAccount } from '../providers/claude/claude-managed-account-usage'
import { getClaudeUsageHostDenialSeq } from '../providers/claude/claude-usage-admission'
import type { ClaudeUsageAdmissionOutcome as Out } from '../providers/claude/claude-usage-holds'
import { isIdenticalClaudeObservation } from './service-claude-freshness'
import {
  noteSweepRefusal,
  noteSweepRetry,
  rotateAfter,
  type ActivePass,
  type Def,
  type InactiveClaudeCoordinatorState
} from './service-inactive-claude-coordination'
import { keepKnownFullReading } from './service-result-policy'
import { INACTIVE_FETCH_DEBOUNCE_MS } from './service-types'

const INACTIVE_CLAUDE_PACING_MS = 2_000
type CycleRef = { controller: AbortController | null; signal: AbortSignal | null }

type InactiveClaudeFetchHost = {
  coord: InactiveClaudeCoordinatorState
  isEnabled: (nativeChatPreview: boolean) => boolean
  isStopped: () => boolean
  getLastFetchAt: () => number
  setLastFetchAt: (at: number) => void
  resolveAccounts: () => InactiveClaudeAccount[]
  isRetryAfterActive: (limits: Limits | null) => boolean
  getGeneration: () => number
  beginCycle: () => { controller: AbortController; signal: AbortSignal }
  finishCycle: (controller: AbortController) => void
  readsByHome: () => Map<string, Promise<Limits>>
  allowUsagePanelSupplement: () => boolean
  networkProxySettings: () => ClaudeUsageProxySettings | undefined
  cache: Map<string, Limits>
  fetching: Set<string>
  mergeFetch: (f: Limits, b: Limits | null, c: Limits | null, at: number) => Limits
  recordReading: (limits: Limits, accountId: string | null) => void
  pushToRenderer: () => void
}

const recordedClaudeAccountId = (applied: Limits, fallbackId: string): string | null => {
  const readingAccount = applied.usageMetadata?.readingAccount
  return readingAccount ? readingAccount.accountId : fallbackId
}

const sameCachedError = (p: Limits | null, f: Limits): boolean =>
  p?.status === 'error' &&
  f.status === 'error' &&
  p.error === f.error &&
  p.usageMetadata?.failureKind === f.usageMetadata?.failureKind &&
  p.usageMetadata?.retryAtMs === f.usageMetadata?.retryAtMs
const hasActiveDenial = (c: InactiveClaudeCoordinatorState, now: number) =>
  c.explicitFreshDenial !== null &&
  now >= c.explicitFreshDenial.at &&
  now - c.explicitFreshDenial.at < INACTIVE_FETCH_DEBOUNCE_MS
const mkPass = (
  h: InactiveClaudeFetchHost,
  d: Def,
  p: boolean,
  force: boolean,
  r: CycleRef,
  only?: ReadonlySet<string>
): ActivePass => ({
  promise: d.promise,
  generation: h.getGeneration(),
  nativeChatPreview: p,
  only,
  force,
  isAborted: () => r.signal?.aborted === true,
  abort: () => r.controller?.abort()
})

function pruneInactiveMaps(host: InactiveClaudeFetchHost, ids: ReadonlySet<string>): boolean {
  let pruned = false
  host.cache.forEach((_, id) => void (!ids.has(id) && (host.cache.delete(id), (pruned = true))))
  host.fetching.forEach((id) => void (!ids.has(id) && (host.fetching.delete(id), (pruned = true))))
  return pruned
}

export async function runInactiveClaudeAccountsCoordinator(
  host: InactiveClaudeFetchHost,
  nativeChatPreview: boolean,
  force: boolean,
  only?: ReadonlySet<string>
): Promise<void> {
  if (!host.isEnabled(nativeChatPreview) || host.isStopped()) {
    return
  }
  const active = host.coord.activePass
  if (active) {
    // Same-generation, compatible, non-aborted passes join regardless of force.
    const same = !active.isAborted() && active.generation === host.getGeneration()
    if (same && (!active.only || only) && (!active.nativeChatPreview || nativeChatPreview)) {
      active.force ||= force && !hasActiveDenial(host.coord, Date.now())
      return active.promise
    }
    const q = host.coord.queuedForce ?? {
      nativeChatPreview,
      force,
      only,
      deferred: Promise.withResolvers<void>()
    }
    q.nativeChatPreview &&= nativeChatPreview
    q.force ||= force
    q.only &&= only
    host.coord.queuedForce = q
    return q.deferred.promise
  }
  const deferred = Promise.withResolvers<void>()
  const cycleRef: CycleRef = { controller: null, signal: null }
  host.coord.activePass = mkPass(host, deferred, nativeChatPreview, force, cycleRef, only)
  void runInactiveClaudeFetchLoop(host, nativeChatPreview, force, deferred, cycleRef, only)
  return deferred.promise
}

async function runInactiveClaudeFetchLoop(
  host: InactiveClaudeFetchHost,
  preview: boolean,
  force: boolean,
  deferred: Def,
  cycleRef: CycleRef,
  only?: ReadonlySet<string>
): Promise<void> {
  try {
    for (;;) {
      ;[cycleRef.controller, cycleRef.signal] = [null, null]
      const startSeq = getClaudeUsageHostDenialSeq()
      let stoppedByDenial = false
      try {
        ;({ stoppedByDenial } = await runInactiveClaudeAccountsPass(
          host,
          preview,
          force,
          cycleRef,
          only
        ))
      } catch (error) {
        console.warn('[rate-limits] Inactive Claude accounts refresh failed:', error)
      } finally {
        deferred.resolve()
      }
      const queued = host.coord.queuedForce
      host.coord.queuedForce = null
      const denied =
        stoppedByDenial ||
        getClaudeUsageHostDenialSeq() !== startSeq ||
        host.coord.sweepRetryAtMs > Date.now()
      if (!queued || host.isStopped() || denied) {
        return void (queued?.deferred.resolve(), (host.coord.activePass = null))
      }
      ;[preview, force, deferred] = [queued.nativeChatPreview, queued.force, queued.deferred]
      only = queued.only
      host.coord.activePass = mkPass(host, deferred, preview, force, cycleRef, only)
    }
  } catch (error) {
    console.warn('[rate-limits] Inactive Claude accounts coordinator failed:', error)
    const queued = host.coord.queuedForce
    void (deferred.resolve(), (host.coord.activePass = null), (host.coord.queuedForce = null))
    queued?.deferred.resolve()
  }
}

async function runInactiveClaudeAccountsPass(
  host: InactiveClaudeFetchHost,
  nativeChatPreview: boolean,
  force: boolean,
  activeCycleRef?: CycleRef,
  only?: ReadonlySet<string>
): Promise<{ stoppedByDenial: boolean }> {
  const [now, lastFetchAt] = [Date.now(), host.getLastFetchAt()]
  const deb =
    lastFetchAt > 0 && now >= lastFetchAt && now - lastFetchAt < INACTIVE_FETCH_DEBOUNCE_MS
  const unretriedIds = host.coord.unretriedIds
  const retryOnly = deb && force && unretriedIds.size > 0
  if (!host.isEnabled(nativeChatPreview) || host.isStopped() || (deb && !retryOnly)) {
    return { stoppedByDenial: false }
  }
  if (host.coord.sweepRetryAtMs > now || (force && hasActiveDenial(host.coord, now))) {
    return { stoppedByDenial: true }
  }
  const allAccounts = host.resolveAccounts()
  const currentIds = new Set(allAccounts.map((a) => a.id))
  const pruned = pruneInactiveMaps(host, currentIds)
  const ordered = only ? allAccounts : rotateAfter(allAccounts, host.coord.lastDeniedId)
  const due = ordered.filter(
    (a) => (!only || only.has(a.id)) && !host.isRetryAfterActive(host.cache.get(a.id) ?? null)
  )
  const held = retryOnly ? due.filter((a) => unretriedIds.has(a.id)) : []
  const accounts = retryOnly ? [] : [...due]
  if (accounts.length + held.length === 0) {
    return (void (pruned && host.pushToRenderer()), { stoppedByDenial: false })
  }
  const [gen, startSeq] = [host.getGeneration(), getClaudeUsageHostDenialSeq()]
  const { controller, signal } = host.beginCycle()
  void (
    activeCycleRef && ([activeCycleRef.controller, activeCycleRef.signal] = [controller, signal])
  )
  let [readsByHome, retrying] = [host.readsByHome(), false]
  const wantsRetry = () => force || host.coord.activePass?.force === true
  const isCancelled = () =>
    signal.aborted ||
    host.isStopped() ||
    gen !== host.getGeneration() ||
    !host.isEnabled(nativeChatPreview)
  const hasDenial = () =>
    getClaudeUsageHostDenialSeq() !== startSeq || host.coord.sweepRetryAtMs > Date.now()
  let [stoppedByDenial, pacedAbort, batchMarked, anyRead] = [false, false, false, false]
  let [lastRealDispatchAt, currentIndex]: [number | null, number] = [null, 0]
  const checkStop = (sig?: AbortSignal): boolean => {
    const denied = hasDenial()
    void (denied && (stoppedByDenial = true))
    return denied || isCancelled() || Boolean(sig?.aborted) ? ((pacedAbort = true), true) : false
  }
  const paceBeforeDispatch = async (readSignal: AbortSignal): Promise<boolean> => {
    if (checkStop(readSignal)) {
      return false
    }
    if (!batchMarked) {
      batchMarked = true
      let added = false
      for (let i = currentIndex; i < accounts.length; i++) {
        const id = accounts[i]!.id
        if (currentIds.has(id) && !host.fetching.has(id)) {
          void (host.fetching.add(id), (added = true))
        }
      }
      void (added && host.pushToRenderer())
    }
    if (lastRealDispatchAt !== null) {
      const waitMs = Math.min(
        INACTIVE_CLAUDE_PACING_MS,
        Math.max(0, lastRealDispatchAt + INACTIVE_CLAUDE_PACING_MS - Date.now())
      )
      if (waitMs > 0) {
        await delayUnlessAborted(waitMs, readSignal)
      }
      return !checkStop(readSignal)
    }
    return true
  }

  try {
    const { fetchInactiveClaudeAccountUsage } =
      await import('../providers/claude/claude-managed-account-usage')
    for (let i = 0; ; i++) {
      if (i === accounts.length) {
        if (retrying || held.length === 0 || !wantsRetry()) {
          break
        }
        // The held answers above are in the old map; a retry needs its own reads.
        ;[retrying, batchMarked, readsByHome] = [true, false, new Map()]
        accounts.push(...rotateAfter(held, host.coord.lastDeniedRetryId))
      }
      const account = accounts[i]!
      currentIndex = i
      if ((hasDenial() && (stoppedByDenial = true)) || isCancelled()) {
        break
      }
      if (!currentIds.has(account.id)) {
        continue
      }
      const row: { o?: Out; r?: number } = {}
      let rowChanged = (pacedAbort = false)
      const before = host.cache.get(account.id) ?? null
      try {
        const startedAt = Date.now()
        const fresh = await fetchInactiveClaudeAccountUsage(account, {
          explicit: retrying,
          allowUsagePanelSupplement: host.allowUsagePanelSupplement(),
          networkProxySettings: host.networkProxySettings(),
          readsByHome,
          paceBeforeDispatch,
          shouldCancelBeforeSend: () => checkStop(signal),
          onAdmissionOutcome: (o, r) => void ((row.o = o), (row.r = r)),
          onFreshDenial: (ms, n) => noteSweepRefusal(host.coord, !only, ms, n),
          signal
        })
        if (isCancelled() || !currentIds.has(account.id)) {
          break
        }
        const { o: outcome, r: retryAt } = row
        anyRead ||= fresh.status === 'ok'
        if (retrying && outcome === 'fresh-http-denial') {
          host.coord.lastDeniedRetryId = account.id
        } else if (
          !retrying &&
          outcome === 'cached-auth-or-400-hold' &&
          (fresh.usageMetadata?.failureKind === 'usage-unavailable' ||
            fresh.usageMetadata?.failureKind === 'no-subscription')
        ) {
          held.push(account)
        }
        if (outcome === 'cached-429-hold' || outcome === 'fresh-http-denial') {
          if (!retrying && !only) {
            host.coord.lastDeniedId = account.id
          }
          const isRl =
            outcome === 'cached-429-hold' || fresh.usageMetadata?.failureKind === 'rate-limited'
          void (isRl && noteSweepRetry(host.coord, retryAt ?? fresh.usageMetadata?.retryAtMs))
          stoppedByDenial = true
        } else if (outcome === 'network-dispatched') {
          lastRealDispatchAt = Date.now()
        }
        if (!pacedAbort && !(outcome === 'pre-dispatch-error' && hasDenial())) {
          const current = host.cache.get(account.id) ?? null
          const isHeld = outcome === 'cached-auth-or-400-hold' || outcome === 'cached-429-hold'
          const merged =
            isHeld && sameCachedError(current, fresh)
              ? current
              : host.mergeFetch(fresh, before, current, startedAt)
          const applied = only && merged ? keepKnownFullReading(merged, current) : merged
          if (applied && !isIdenticalClaudeObservation(current, applied)) {
            host.cache.set(account.id, applied)
            host.recordReading(applied, recordedClaudeAccountId(applied, account.id))
            rowChanged = true
          }
        }
      } catch {
        // Isolate each account's Keychain/network failure so siblings continue.
      }
      void ((host.fetching.delete(account.id) || rowChanged) && host.pushToRenderer())
      if (stoppedByDenial || (stoppedByDenial = hasDenial())) {
        break
      }
    }
    // A switch's pass leaves the menu's own pause and retries alone.
    if (!isCancelled() && !only) {
      if (anyRead && !stoppedByDenial && !retryOnly) {
        host.coord.sweepStrikes = Math.max(0, host.coord.sweepStrikes - 1)
      }
      const skipped = wantsRetry() || stoppedByDenial ? [] : held
      host.coord.unretriedIds = new Set(skipped.map((a) => a.id))
      // A retry-only pass read no other account, so it must not delay their next read.
      void (!retryOnly && host.setLastFetchAt(Date.now()))
    }
  } finally {
    void (host.fetching.size > 0 && (host.fetching.clear(), host.pushToRenderer()))
    host.finishCycle(controller)
  }
  return { stoppedByDenial: stoppedByDenial || hasDenial() }
}
