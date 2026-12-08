import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import { hasReachedAppVersion } from '../../../shared/app-lifecycle/identity/app-version'
import type {
  AntigravityAccountUsage,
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
import { MIN_REFETCH_MS } from './service-types'

export type InactiveAntigravityQueueState = {
  inFlight: Promise<void> | null
  forceQueued: boolean
  signInHolds: Map<string, string>
  lastReadAt: Map<string, number>
}

export type InactiveAntigravityQueueHost = {
  state: InactiveAntigravityQueueState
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
}

/** Joins an in-flight inactive Antigravity fetch or starts one; explicit refresh queues one forced pass. */
export function startInactiveAntigravityFetch(
  host: InactiveAntigravityQueueHost,
  force: boolean
): Promise<void> {
  const recorder = host.recorder()
  if (
    process.platform === 'win32' ||
    host.target().runtime !== 'host' ||
    !host.isEnabled() ||
    !recorder?.readInactiveCandidates ||
    !recorder?.recordInactiveReadings
  ) {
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
      if (!currentRecorder) {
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

function pruneMapKeys(map: Map<string, unknown>, keep: ReadonlySet<string>): void {
  for (const key of map.keys()) {
    if (!keep.has(key)) {
      map.delete(key)
    }
  }
}

const INACTIVE_FLUSH_BATCH_SIZE = 5
const INACTIVE_FLUSH_INTERVAL_MS = 10_000

async function runInactiveAntigravityPass(
  host: InactiveAntigravityQueueHost,
  recorder: AntigravityAccountUsageRecorder,
  force: boolean
): Promise<void> {
  const target = host.target()
  if (
    target.runtime !== 'host' ||
    !host.isEnabled() ||
    !recorder.readInactiveCandidates ||
    !recorder.recordInactiveReadings
  ) {
    return
  }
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

  const pendingUpdates: InactiveAntigravityUsageRecordInput[] = []
  let lastFlushAt = Date.now()
  const flushPending = async (): Promise<void> => {
    if (pendingUpdates.length === 0) {
      return
    }
    const batch = pendingUpdates.splice(0)
    lastFlushAt = Date.now()
    try {
      const updated = await recorder.recordInactiveReadings!(target, batch)
      if (updated && !isCancelled()) {
        host.publishAccounts(updated, targetKey)
      }
    } catch {
      // Best-effort flush; next open retries if vault write failed.
    }
  }
  try {
    await sweepStaleInactiveAntigravityHomes()
    while (host.isActiveLaneFetching() && !isCancelled()) {
      await host.waitForActiveLaneIdle()
    }
    if (isCancelled()) {
      return
    }
    const snapshot = await recorder.readInactiveCandidates(target, signal)
    if (isCancelled()) {
      return
    }
    const currentIds = new Set(snapshot.accounts.map((account) => account.id))
    pruneMapKeys(host.state.signInHolds, currentIds)
    pruneMapKeys(host.state.lastReadAt, currentIds)
    if (snapshot.accounts.length === 0) {
      return
    }

    const now = Date.now()
    const skipActiveId =
      snapshot.activeAccountId ?? (snapshot.hasActiveLogin ? snapshot.selectedAccountId : null)
    const eligible = snapshot.accounts.filter((account) => {
      if (account.id === skipActiveId || AGY_HOST_SELECTION.hasTrackedProcess(account.id)) {
        return false
      }
      if (!isEligibleInactiveAntigravityCredential(account.credentials)) {
        return false
      }
      if (force) {
        return true
      }
      const heldCredentials = host.state.signInHolds.get(account.id)
      if (heldCredentials === account.credentials) {
        return false
      }
      if (heldCredentials !== undefined) {
        host.state.signInHolds.delete(account.id)
      }
      const lastReadAt = Math.max(
        account.storedReadingUpdatedAt ?? Number.NEGATIVE_INFINITY,
        host.state.lastReadAt.get(account.id) ?? Number.NEGATIVE_INFINITY
      )
      const elapsed = now - lastReadAt
      return elapsed < 0 || elapsed >= MIN_REFETCH_MS
    })
    if (eligible.length === 0) {
      return
    }

    const runner = await prepareHostAntigravityRunner(antigravityCommandName(), {
      networkProxySettings: host.networkProxySettings(),
      signal
    })
    if (!runner || isCancelled()) {
      return
    }
    const version = await runner.verifyVersion()
    if (
      !version.supported ||
      !hasReachedAppVersion(version.version, ANTIGRAVITY_MIN_INACTIVE_USAGE_VERSION) ||
      isCancelled()
    ) {
      return
    }

    for (const account of eligible) {
      if (isCancelled()) {
        break
      }
      while (host.isActiveLaneFetching() && !isCancelled()) {
        await host.waitForActiveLaneIdle()
      }
      if (isCancelled()) {
        break
      }
      if (AGY_HOST_SELECTION.hasTrackedProcess(account.id)) {
        continue
      }
      try {
        const outcome = await fetchInactiveAntigravityAccountUsage(account, runner, { signal })
        if (outcome.kind === 'unsupported-runtime' || isCancelled()) {
          break
        }
        if (outcome.kind === 'skipped') {
          continue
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
    host.finishCycle(controller)
  }
}
