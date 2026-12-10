import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import { hasReachedAppVersion } from '../../../shared/app-lifecycle/identity/app-version'
import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import type {
  AntigravityAccountUsage,
  InactiveAntigravityRead,
  InactiveAntigravityReadStatus,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import { AGY_HOST_SELECTION } from '../../antigravity/agy-account-selection'
import type { InactiveAntigravityUsageRecordInput } from '../../antigravity/native-account-inactive-usage'
import type { AntigravityAccountUsageRecorder } from '../providers/antigravity/antigravity-account-usage'
import {
  ANTIGRAVITY_MIN_INACTIVE_USAGE_VERSION,
  fetchInactiveAntigravityAccountUsage,
  isEligibleInactiveAntigravityCredential,
  sweepStaleInactiveAntigravityHomes
} from '../providers/antigravity/antigravity-inactive-account-usage'
import { antigravityCommandName } from '../providers/antigravity/antigravity-usage-command'
import { isAntigravityUsageRuntimeUnsupported } from '../providers/antigravity/antigravity-usage-fetcher'
import { prepareHostAntigravityRunner } from '../providers/antigravity/antigravity-usage-host-program'
import { INACTIVE_FETCH_DEBOUNCE_MS, MIN_REFETCH_MS } from './service-types'

export const INACTIVE_ANTIGRAVITY_PROBE_STAGGER_MS = 1_500
const INACTIVE_FLUSH_BATCH_SIZE = 5
const INACTIVE_FLUSH_INTERVAL_MS = 10_000

export type InactiveAntigravityQueueHost = {
  state: {
    inFlight: Promise<void> | null
    forceQueued: boolean
    signInHolds: Map<string, string>
    lastReadAt: Map<string, number>
    readStatus: Map<string, InactiveAntigravityReadStatus>
  }
  target: () => RateLimitRuntimeTarget
  recorder: () => AntigravityAccountUsageRecorder | null
  beginCycle: () => { controller: AbortController; signal: AbortSignal }
  finishCycle: (controller: AbortController) => void
  isEnabled: () => boolean
  isStopped: () => boolean
  isActiveLaneFetching: () => boolean
  waitForActiveLaneIdle: () => Promise<void>
  antigravityGeneration: () => number
  networkProxySettings: () => NetworkProxySettings | undefined
  publishAccounts: (accounts: AntigravityAccountUsage[], targetKey: string) => void
  publishReadStatus: () => void
}

const canRunPass = (
  h: InactiveAntigravityQueueHost,
  r: AntigravityAccountUsageRecorder | null
): r is AntigravityAccountUsageRecorder =>
  process.platform !== 'win32' &&
  h.target().runtime === 'host' &&
  h.isEnabled() &&
  Boolean(r?.readInactiveCandidates && r?.recordInactiveReadings)

/** Inactive reads run on the host target only, so its statuses are published only there. */
export function publishedInactiveAntigravityReads(
  readStatus: ReadonlyMap<string, InactiveAntigravityReadStatus>,
  target: RateLimitRuntimeTarget
): InactiveAntigravityRead[] {
  return target.runtime === 'host'
    ? [...readStatus].map(([accountId, status]) => ({ accountId, status }))
    : []
}

/** Joins an in-flight inactive Antigravity fetch or starts one; explicit refresh queues one forced pass. */
export function startInactiveAntigravityFetch(
  host: InactiveAntigravityQueueHost,
  force: boolean
): Promise<void> {
  if (!canRunPass(host, host.recorder())) {
    return Promise.resolve()
  }
  if (host.state.inFlight) {
    if (force) {
      host.state.forceQueued = true
    }
    return host.state.inFlight
  }
  const run = (async () => {
    for (let runForce = force; !host.isStopped(); runForce = true) {
      const currentRecorder = host.recorder()
      if (!canRunPass(host, currentRecorder)) {
        break
      }
      await runInactiveAntigravityPass(host, currentRecorder, runForce)
      if (!host.state.forceQueued) {
        break
      }
      host.state.forceQueued = false
    }
  })().finally(() => {
    host.state.forceQueued = false
    if (host.state.inFlight === run) {
      host.state.inFlight = null
    }
  })
  host.state.inFlight = run
  return run
}

async function runInactiveAntigravityPass(
  host: InactiveAntigravityQueueHost,
  recorder: AntigravityAccountUsageRecorder,
  force: boolean
): Promise<void> {
  const target = host.target()
  const targetKey = localAccountRuntimeTargetKey(target)
  if (isAntigravityUsageRuntimeUnsupported(targetKey)) {
    return
  }
  const startGeneration = host.antigravityGeneration()
  const { controller, signal } = host.beginCycle()
  const isCancelled = (): boolean =>
    signal.aborted ||
    host.isStopped() ||
    !host.isEnabled() ||
    host.antigravityGeneration() !== startGeneration ||
    localAccountRuntimeTargetKey(host.target()) !== targetKey

  const readStatus = host.state.readStatus
  const setStatus = (ids: Iterable<string>, status: InactiveAntigravityReadStatus | null): void => {
    for (const id of ids) {
      if (status) {
        readStatus.set(id, status)
      } else {
        readStatus.delete(id)
      }
    }
    host.publishReadStatus()
  }
  const pendingUpdates: InactiveAntigravityUsageRecordInput[] = []
  let lastFlushAt = Date.now()
  const flushPending = async (): Promise<void> => {
    if (pendingUpdates.length === 0) {
      return
    }
    lastFlushAt = Date.now()
    const flushed = pendingUpdates.splice(0)
    const updated = await recorder.recordInactiveReadings!(target, flushed).catch(() => null)
    if (updated && !isCancelled()) {
      host.publishAccounts(updated, targetKey)
    }
    // Why: an ok read stays "reading" until its row has the reading, so it never flashes unavailable.
    const read = flushed.filter((u) => u.limits).map((u) => u.accountId)
    setStatus(read, updated ? null : 'failed')
  }
  const waitActiveIdle = async (): Promise<boolean> => {
    while (host.isActiveLaneFetching() && !isCancelled()) {
      await host.waitForActiveLaneIdle()
    }
    return isCancelled()
  }
  try {
    await sweepStaleInactiveAntigravityHomes()
    if (await waitActiveIdle()) {
      return
    }
    const snapshot = await recorder.readInactiveCandidates!(target, signal)
    if (isCancelled()) {
      return
    }
    const currentIds = new Set(snapshot.accounts.map((a) => a.id))
    for (const map of [host.state.signInHolds, host.state.lastReadAt, readStatus]) {
      map.forEach((_, key) => {
        if (!currentIds.has(key)) {
          map.delete(key)
        }
      })
    }
    const now = Date.now()
    const skipActiveId =
      snapshot.activeAccountId ?? (snapshot.hasActiveLogin ? snapshot.selectedAccountId : null)
    const unsupportedSignIns: string[] = []
    const eligible = snapshot.accounts.filter((account) => {
      if (account.id === skipActiveId || AGY_HOST_SELECTION.hasTrackedProcess(account.id)) {
        return false
      }
      if (!isEligibleInactiveAntigravityCredential(account.credentials)) {
        unsupportedSignIns.push(account.id)
        return false
      }
      if (!force) {
        const held = host.state.signInHolds.get(account.id)
        if (held === account.credentials) {
          return false
        }
        if (held !== undefined) {
          host.state.signInHolds.delete(account.id)
        }
      }
      const stored = account.storedReadingUpdatedAt
      const lastReadAt = Math.max(
        stored !== null && stored <= now ? stored : Number.NEGATIVE_INFINITY,
        host.state.lastReadAt.get(account.id) ?? Number.NEGATIVE_INFINITY
      )
      const elapsed = now - lastReadAt
      // Hard 60 s floor per account even on explicit Refresh; 5 min floor on popover open.
      return elapsed < 0 || elapsed >= (force ? INACTIVE_FETCH_DEBOUNCE_MS : MIN_REFETCH_MS)
    })
    const eligibleIds = eligible.map((account) => account.id)
    readStatus.forEach((status, id) => {
      if (status === 'unsupported-sign-in') {
        readStatus.delete(id)
      }
    })
    unsupportedSignIns.forEach((id) => readStatus.set(id, 'unsupported-sign-in'))
    setStatus(eligibleIds, 'reading')
    const runner =
      eligible.length === 0
        ? null
        : await prepareHostAntigravityRunner(antigravityCommandName(), {
            networkProxySettings: host.networkProxySettings(),
            signal
          })
    const version = runner && !isCancelled() ? await runner.verifyVersion() : null
    if (!runner || isCancelled()) {
      return
    }
    if (
      !version?.supported ||
      !hasReachedAppVersion(version.version, ANTIGRAVITY_MIN_INACTIVE_USAGE_VERSION)
    ) {
      setStatus(eligibleIds, version ? 'old-agy' : 'failed')
      return
    }

    let staggerNext = false
    for (const account of eligible) {
      if (isCancelled() || AGY_HOST_SELECTION.hasTrackedProcess(account.id)) {
        if (isCancelled()) {
          break
        }
        setStatus([account.id], null)
        continue
      }
      if (staggerNext) {
        await delayUnlessAborted(INACTIVE_ANTIGRAVITY_PROBE_STAGGER_MS, signal)
      }
      if (isCancelled() || (await waitActiveIdle())) {
        break
      }
      if (AGY_HOST_SELECTION.hasTrackedProcess(account.id)) {
        setStatus([account.id], null)
        continue
      }
      staggerNext = true
      try {
        const outcome = await fetchInactiveAntigravityAccountUsage(account, runner, { signal })
        if (outcome.kind === 'unsupported-runtime') {
          setStatus(
            eligibleIds.filter((id) => readStatus.get(id) === 'reading'),
            'old-agy'
          )
          break
        }
        if (isCancelled()) {
          break
        }
        if (outcome.kind === 'skipped') {
          setStatus([account.id], 'failed')
          continue
        }
        if (outcome.kind !== 'ok') {
          setStatus([account.id], outcome.kind === 'sign-in-hold' ? 'sign-in-hold' : 'failed')
        }
        host.state.lastReadAt.set(account.id, Date.now())
        if (outcome.kind === 'sign-in-hold') {
          host.state.signInHolds.set(account.id, account.credentials)
        } else if (outcome.kind === 'ok') {
          host.state.signInHolds.delete(account.id)
        }
        if (outcome.kind === 'ok' || outcome.refreshedCredentials) {
          pendingUpdates.push({
            accountId: account.id,
            originalCredentials: account.credentials,
            refreshedCredentials: outcome.refreshedCredentials,
            limits: outcome.kind === 'ok' ? outcome.limits : null
          })
        }
      } catch {
        // Isolate each account's failure so sibling accounts continue.
        setStatus([account.id], 'failed')
      }
      if (
        pendingUpdates.length >= INACTIVE_FLUSH_BATCH_SIZE ||
        (pendingUpdates.length > 0 && Date.now() - lastFlushAt >= INACTIVE_FLUSH_INTERVAL_MS)
      ) {
        await flushPending()
      }
    }
  } finally {
    await flushPending()
    // A cancelled pass leaves its unread accounts as they were before it, not stuck reading.
    setStatus(
      [...readStatus].filter(([, status]) => status === 'reading').map(([id]) => id),
      null
    )
    host.finishCycle(controller)
  }
}
