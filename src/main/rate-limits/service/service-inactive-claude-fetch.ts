import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import type { InactiveClaudeAccount } from '../providers/claude/claude-managed-account-usage'
import {
  consumeExplicitClaudeFreshDenial,
  getClaudeInactiveSweepRetryAtMs,
  getClaudeUsageHostDenialSeq,
  noteClaudeInactiveSweepRateLimit
} from '../providers/claude/claude-usage-admission'
import type { ClaudeUsageAdmissionOutcome } from '../providers/claude/claude-usage-holds'
import { isIdenticalClaudeObservation } from './service-claude-freshness'
import { INACTIVE_FETCH_DEBOUNCE_MS } from './service-types'

export const INACTIVE_CLAUDE_PACING_MS = 2_000

type ActivePass = {
  promise: Promise<void>
  generation: number
  nativeChatPreview: boolean
  isAborted: () => boolean
}
type QueuedPass = {
  nativeChatPreview: boolean
  force: boolean
  deferred: PromiseWithResolvers<void>
}
type SignalRef = { signal: AbortSignal | null }

export type InactiveClaudeFetchHost = {
  isEnabled: (nativeChatPreview: boolean) => boolean
  isStopped: () => boolean
  getLastFetchAt: () => number
  setLastFetchAt: (at: number) => void
  resolveAccounts: () => InactiveClaudeAccount[]
  isRetryAfterActive: (limits: ProviderRateLimits | null) => boolean
  getGeneration: () => number
  beginCycle: () => { controller: AbortController; signal: AbortSignal }
  finishCycle: (controller: AbortController) => void
  readsByHome: () => Map<string, Promise<ProviderRateLimits>>
  allowUsagePanelSupplement: () => boolean
  networkProxySettings: () => NetworkProxySettings | undefined
  cache: Map<string, ProviderRateLimits>
  fetching: Set<string>
  mergeFetch: (
    fresh: ProviderRateLimits,
    before: ProviderRateLimits | null,
    current: ProviderRateLimits | null,
    startedAt: number
  ) => ProviderRateLimits
  recordReading: (limits: ProviderRateLimits, accountId: string) => void
  pushToRenderer: () => void
  getActivePass: () => ActivePass | null
  setActivePass: (pass: ActivePass | null) => void
  takeQueuedForce: () => QueuedPass | null
  setQueuedForce: (queued: QueuedPass | null) => void
}

const sameCachedError = (p: ProviderRateLimits | null, f: ProviderRateLimits): boolean =>
  p?.status === 'error' &&
  f.status === 'error' &&
  p.error === f.error &&
  p.usageMetadata?.failureKind === f.usageMetadata?.failureKind &&
  p.usageMetadata?.retryAtMs === f.usageMetadata?.retryAtMs

const makeActivePass = (
  host: InactiveClaudeFetchHost,
  deferred: PromiseWithResolvers<void>,
  nativeChatPreview: boolean,
  signalRef: SignalRef
): ActivePass => ({
  promise: deferred.promise,
  generation: host.getGeneration(),
  nativeChatPreview,
  isAborted: () => signalRef.signal?.aborted === true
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
  force: boolean
): Promise<void> {
  if (!host.isEnabled(nativeChatPreview) || host.isStopped()) {
    return
  }
  const active = host.getActivePass()
  if (active) {
    // Same-generation, compatible, non-aborted passes join regardless of force.
    const compatible =
      !active.isAborted() &&
      active.generation === host.getGeneration() &&
      (!active.nativeChatPreview || nativeChatPreview)
    if (compatible) {
      void (force && consumeExplicitClaudeFreshDenial())
      await active.promise
      return
    }
    const queued = host.takeQueuedForce() ?? {
      nativeChatPreview,
      force,
      deferred: Promise.withResolvers<void>()
    }
    void ((queued.nativeChatPreview &&= nativeChatPreview), (queued.force ||= force))
    host.setQueuedForce(queued)
    await queued.deferred.promise
    return
  }
  const [deferred, signalRef]: [PromiseWithResolvers<void>, SignalRef] = [
    Promise.withResolvers<void>(),
    { signal: null }
  ]
  host.setActivePass(makeActivePass(host, deferred, nativeChatPreview, signalRef))
  void runInactiveClaudeFetchLoop(host, nativeChatPreview, force, deferred, signalRef)
  await deferred.promise
}

async function runInactiveClaudeFetchLoop(
  host: InactiveClaudeFetchHost,
  initialPreview: boolean,
  initialForce: boolean,
  initialDeferred: PromiseWithResolvers<void>,
  signalRef: SignalRef
): Promise<void> {
  let [preview, force, deferred] = [initialPreview, initialForce, initialDeferred]
  try {
    for (;;) {
      signalRef.signal = null
      let stoppedByDenial = false
      try {
        ;({ stoppedByDenial } = await runInactiveClaudeAccountsPass(
          host,
          preview,
          force,
          signalRef
        ))
      } catch (error) {
        console.warn('[rate-limits] Inactive Claude accounts refresh failed:', error)
      } finally {
        deferred.resolve()
      }
      const queued = host.takeQueuedForce()
      if (!queued || host.isStopped() || stoppedByDenial) {
        void (stoppedByDenial && consumeExplicitClaudeFreshDenial(), queued?.deferred.resolve())
        host.setActivePass(null)
        return
      }
      ;[preview, force, deferred] = [queued.nativeChatPreview, queued.force, queued.deferred]
      host.setActivePass(makeActivePass(host, deferred, preview, signalRef))
    }
  } catch (error) {
    console.warn('[rate-limits] Inactive Claude accounts coordinator failed:', error)
    void (deferred.resolve(), host.setActivePass(null), host.takeQueuedForce()?.deferred.resolve())
  }
}

export async function runInactiveClaudeAccountsPass(
  host: InactiveClaudeFetchHost,
  nativeChatPreview: boolean,
  force: boolean,
  activeSignalRef?: SignalRef
): Promise<{ stoppedByDenial: boolean }> {
  const [now, lastFetchAt] = [Date.now(), host.getLastFetchAt()]
  const debounced =
    lastFetchAt > 0 && now >= lastFetchAt && now - lastFetchAt < INACTIVE_FETCH_DEBOUNCE_MS
  if (!host.isEnabled(nativeChatPreview) || host.isStopped() || debounced) {
    return { stoppedByDenial: false }
  }
  if (getClaudeInactiveSweepRetryAtMs() > now || (force && consumeExplicitClaudeFreshDenial())) {
    return { stoppedByDenial: true }
  }
  const allAccounts = host.resolveAccounts()
  const currentIds = new Set(allAccounts.map((a) => a.id))
  const pruned = pruneInactiveMaps(host, currentIds)
  const accounts = allAccounts.filter((a) => !host.isRetryAfterActive(host.cache.get(a.id) ?? null))
  if (accounts.length === 0) {
    void (pruned && host.pushToRenderer())
    return { stoppedByDenial: false }
  }
  const [fetchGeneration, startDenialSeq] = [host.getGeneration(), getClaudeUsageHostDenialSeq()]
  const { controller, signal } = host.beginCycle()
  void (activeSignalRef && (activeSignalRef.signal = signal))
  const readsByHome = host.readsByHome()
  const isCancelled = () =>
    signal.aborted ||
    host.isStopped() ||
    fetchGeneration !== host.getGeneration() ||
    !host.isEnabled(nativeChatPreview)
  const hasHostDenial = () =>
    getClaudeUsageHostDenialSeq() !== startDenialSeq ||
    getClaudeInactiveSweepRetryAtMs() > Date.now()

  let [stoppedByDenial, pacedAbort] = [false, false]
  let [lastRealDispatchAt, activeId]: [number | null, string | null] = [null, null]
  const checkStop = (sig: AbortSignal) =>
    isCancelled() || sig.aborted
      ? (pacedAbort = true)
      : hasHostDenial()
        ? (stoppedByDenial = pacedAbort = true)
        : false
  const paceBeforeDispatch = async (readSignal: AbortSignal): Promise<boolean> => {
    if (checkStop(readSignal)) {
      return false
    }
    if (activeId && !host.fetching.has(activeId)) {
      void (host.fetching.add(activeId), host.pushToRenderer())
    }
    if (lastRealDispatchAt !== null) {
      const waitMs = Math.min(
        INACTIVE_CLAUDE_PACING_MS,
        Math.max(0, lastRealDispatchAt + INACTIVE_CLAUDE_PACING_MS - Date.now())
      )
      if (waitMs > 0) {
        await delayUnlessAborted(waitMs, readSignal)
      }
      if (checkStop(readSignal)) {
        return false
      }
    }
    return true
  }

  try {
    const { fetchInactiveClaudeAccountUsage } =
      await import('../providers/claude/claude-managed-account-usage')
    for (const account of accounts) {
      if (isCancelled() || (hasHostDenial() && (stoppedByDenial = true))) {
        break
      }
      if (!currentIds.has(account.id)) {
        continue
      }
      let outcome: ClaudeUsageAdmissionOutcome | undefined
      let outcomeRetryAtMs: number | undefined
      let rowChanged = false
      ;[activeId, pacedAbort] = [account.id, false]
      const before = host.cache.get(account.id) ?? null
      if (!before) {
        void (host.fetching.add(account.id), host.pushToRenderer())
      }
      try {
        const startedAt = Date.now()
        const fresh = await fetchInactiveClaudeAccountUsage(account, {
          allowUsagePanelSupplement: host.allowUsagePanelSupplement(),
          networkProxySettings: host.networkProxySettings(),
          readsByHome,
          paceBeforeDispatch,
          onAdmissionOutcome: (next, retryAtMs) =>
            void ((outcome = next), (outcomeRetryAtMs = retryAtMs)),
          signal
        })
        if (isCancelled()) {
          break
        }
        if (outcome === 'cached-429-hold' || outcome === 'fresh-http-denial') {
          if (
            outcome === 'cached-429-hold' ||
            fresh.usageMetadata?.failureKind === 'rate-limited'
          ) {
            noteClaudeInactiveSweepRateLimit(outcomeRetryAtMs ?? fresh.usageMetadata?.retryAtMs)
          }
          stoppedByDenial = true
        } else if (outcome === 'network-dispatched') {
          lastRealDispatchAt = Date.now()
        }
        if (!pacedAbort) {
          const current = host.cache.get(account.id) ?? null
          const isHeld = outcome === 'cached-auth-or-400-hold' || outcome === 'cached-429-hold'
          if (!(isHeld && sameCachedError(current, fresh))) {
            const applied = host.mergeFetch(fresh, before, current, startedAt)
            if (!isIdenticalClaudeObservation(current, applied)) {
              void (host.cache.set(account.id, applied), host.recordReading(applied, account.id))
              rowChanged = true
            }
          }
        }
      } catch {
        // Isolate each account's Keychain/network failure so siblings continue.
      }
      void ((host.fetching.delete(account.id) || rowChanged) && host.pushToRenderer())
      if (stoppedByDenial || hasHostDenial()) {
        stoppedByDenial = true
        break
      }
    }
    void (!isCancelled() && host.setLastFetchAt(Date.now()))
  } finally {
    if (host.fetching.size > 0) {
      void (host.fetching.clear(), host.pushToRenderer())
    }
    host.finishCycle(controller)
  }
  return { stoppedByDenial }
}
