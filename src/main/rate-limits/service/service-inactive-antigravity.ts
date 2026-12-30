import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  InactiveAntigravityReadStatus,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'
import type {
  InactiveAntigravityCandidatesSnapshot,
  InactiveAntigravityUsageRecordInput
} from '../../antigravity/accounts/native-account-inactive-usage'
import type { AntigravityAccountUsageRecorder } from '../providers/antigravity/antigravity-account-usage'
import {
  fetchInactiveAntigravityAccountUsage,
  isEligibleInactiveAntigravityCredential,
  sweepStaleInactiveAntigravityHomes
} from '../providers/antigravity/antigravity-inactive-account-usage'
import { supportsInactiveAntigravityUsageOnPlatform } from '../providers/antigravity/antigravity-usage-command'
import { isAntigravityUsageRuntimeUnsupported } from '../providers/antigravity/antigravity-usage-fetcher'
import type { AntigravityUsageProxySettings } from '../providers/antigravity/antigravity-usage-proxy-env'
import { createReadStatusPass } from './inactive-antigravity-read-status'
import { isWithinReadFloor, prepareInactiveRunner } from './service-inactive-antigravity-runner'

export const INACTIVE_ANTIGRAVITY_PROBE_STAGGER_MS = 1_500
const INACTIVE_FLUSH_BATCH_SIZE = 5
const INACTIVE_FLUSH_INTERVAL_MS = 10_000

export type InactiveAntigravityProbeOutcome = {
  outcome: Awaited<ReturnType<typeof fetchInactiveAntigravityAccountUsage>> | null
  finishedAt: number
}

export type AgySwitchCheck = {
  enough: (id: string, limits: ProviderRateLimits) => boolean
  expired: () => boolean
  /** The menu's own pass would make the selection look busy, so it starts after the switch. */
  switchEnded: () => Promise<void>
}

export type InactiveAntigravityQueueHost = {
  state: {
    inFlight: Promise<void> | null
    scoped: AgySwitchCheck | null
    forceQueued: boolean
    signInHolds: Map<string, string>
    lastReadAt: Map<string, number>
    readStatus: Map<string, InactiveAntigravityReadStatus>
    inFlightProbes: Map<string, Promise<InactiveAntigravityProbeOutcome>>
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
  networkProxySettings: () => AntigravityUsageProxySettings | undefined
  publishAccounts: (accounts: AntigravityAccountUsage[], targetKey: string) => void
  publishReadStatus: () => void
}

export const canRunPass = (
  h: InactiveAntigravityQueueHost,
  r: AntigravityAccountUsageRecorder | null,
  switchCheck: boolean
): r is AntigravityAccountUsageRecorder =>
  supportsInactiveAntigravityUsageOnPlatform(process.platform, switchCheck) &&
  h.target().runtime === 'host' &&
  h.isEnabled() &&
  Boolean(r?.readInactiveCandidates && r?.recordInactiveReadings)

export function probeInactiveAccount(
  host: InactiveAntigravityQueueHost,
  account: { id: string; credentials: string },
  runner: NonNullable<Awaited<ReturnType<typeof prepareInactiveRunner>>>,
  signal: AbortSignal,
  saveRenewal: (input: InactiveAntigravityUsageRecordInput) => Promise<void>
): Promise<InactiveAntigravityProbeOutcome> {
  const prevReadAt = host.state.lastReadAt.get(account.id)
  host.state.lastReadAt.set(account.id, Date.now())
  const run = (async (): Promise<InactiveAntigravityProbeOutcome> => {
    const read = () =>
      fetchInactiveAntigravityAccountUsage(account, runner, { signal, saveRenewal })
    const outcome = await (
      host.recorder()?.readSavedLogin?.(host.target(), account.id, read) ?? read()
    ).then(
      (result) => result ?? { kind: 'skipped' as const },
      () => null
    )
    const finishedAt = Date.now()
    if (!outcome) {
      host.state.lastReadAt.set(account.id, finishedAt)
      return { outcome: null, finishedAt }
    }
    if (outcome.kind === 'skipped' && !outcome.probed) {
      if (prevReadAt === undefined) {
        host.state.lastReadAt.delete(account.id)
      } else {
        host.state.lastReadAt.set(account.id, prevReadAt)
      }
      return { outcome, finishedAt }
    }
    host.state.lastReadAt.set(account.id, finishedAt)
    if (outcome.kind === 'sign-in-hold') {
      host.state.signInHolds.set(account.id, account.credentials)
    } else if (outcome.kind === 'ok') {
      host.state.signInHolds.delete(account.id)
    }
    return { outcome, finishedAt }
  })().finally(() => {
    if (host.state.inFlightProbes.get(account.id) === run) {
      host.state.inFlightProbes.delete(account.id)
    }
  })
  host.state.inFlightProbes.set(account.id, run)
  return run
}

/** Joins an in-flight inactive Antigravity fetch or starts one; explicit refresh queues one forced pass. */
export function startInactiveAntigravityFetch(
  host: InactiveAntigravityQueueHost,
  force: boolean,
  only?: ReadonlySet<string>,
  check?: AgySwitchCheck
): Promise<void> {
  const switchCheck = Boolean(only && check)
  if (!canRunPass(host, host.recorder(), switchCheck)) {
    return Promise.resolve()
  }
  if (host.state.inFlight) {
    const scoped = host.state.scoped
    if (!only && scoped) {
      return host.state.inFlight
        .catch(() => {})
        .then(() => scoped.switchEnded())
        .then(() => (host.isStopped() ? undefined : startInactiveAntigravityFetch(host, force)))
    }
    if (force) {
      host.state.forceQueued = true
    }
    return host.state.inFlight
  }
  host.state.scoped = check ?? null
  const run = (async () => {
    for (let runForce = force; !host.isStopped(); runForce = true) {
      const currentRecorder = host.recorder()
      if (!canRunPass(host, currentRecorder, switchCheck)) {
        break
      }
      await runInactiveAntigravityPass(host, currentRecorder, runForce, only, check)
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

const isSkippedOnHost = (id: string): boolean =>
  AGY_HOST_SELECTION.hasTrackedProcess(id) ||
  // A write-back in place keeps the keychain item's name, so only the mark tells.
  (process.platform === 'darwin' && AGY_HOST_SELECTION.mayHaveDrifted(id))

function eligibleAccounts(
  host: InactiveAntigravityQueueHost,
  snapshot: InactiveAntigravityCandidatesSnapshot,
  reads: ReturnType<typeof createReadStatusPass>,
  force: boolean,
  only?: ReadonlySet<string>
) {
  const byId = new Map(snapshot.accounts.map((a) => [a.id, a]))
  const currentIds = new Set(byId.keys())
  for (const map of [host.state.signInHolds, host.state.lastReadAt]) {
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
  const ordered = only
    ? Array.from(only, (id) => byId.get(id)).filter((a) => a !== undefined)
    : snapshot.accounts
  const eligible = ordered.filter((account) => {
    if (account.id === skipActiveId || isSkippedOnHost(account.id)) {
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
    // Hard 60 s floor per account even on explicit Refresh; 5 min floor on popover open.
    const recent = isWithinReadFloor(
      account.storedReadingUpdatedAt,
      host.state.lastReadAt.get(account.id),
      force,
      now
    )
    // An account a switch check is already reading joins the pass so its result settles the row.
    return !recent || host.state.inFlightProbes.has(account.id)
  })
  if (!only) {
    reads.keepOnly(currentIds, unsupportedSignIns)
  }
  return eligible
}

async function runInactiveAntigravityPass(
  host: InactiveAntigravityQueueHost,
  recorder: AntigravityAccountUsageRecorder,
  force: boolean,
  only?: ReadonlySet<string>,
  check?: AgySwitchCheck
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

  const reads = createReadStatusPass(host.state.readStatus, host.publishReadStatus)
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
    // Why: a read stays "reading" until saved; a skipped save or a stopped pass is left to finish().
    if (!isCancelled()) {
      reads.settleFlush(updated, flushed)
    }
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
    const eligible = eligibleAccounts(host, snapshot, reads, force, only)
    const eligibleIds = eligible.map((account) => account.id)
    reads.markReading(eligibleIds)
    const runner =
      eligible.length === 0
        ? null
        : await prepareInactiveRunner(host, signal, isCancelled, Boolean(only && check), (status) =>
            reads.set(eligibleIds, status)
          )
    if (!runner) {
      return
    }

    let staggerNext = false
    for (const account of eligible) {
      if (isCancelled() || check?.expired()) {
        break
      }
      if (isSkippedOnHost(account.id)) {
        reads.set([account.id], null)
        continue
      }
      if (staggerNext) {
        await delayUnlessAborted(INACTIVE_ANTIGRAVITY_PROBE_STAGGER_MS, signal)
      }
      if (isCancelled() || (await waitActiveIdle()) || check?.expired()) {
        break
      }
      if (isSkippedOnHost(account.id)) {
        reads.set([account.id], null)
        continue
      }
      const shared = host.state.inFlightProbes.get(account.id)
      if (
        !shared &&
        ((!force && host.state.signInHolds.get(account.id) === account.credentials) ||
          isWithinReadFloor(null, host.state.lastReadAt.get(account.id), force, Date.now()))
      ) {
        continue
      }
      staggerNext = true
      // Why: a switch check already reading this account owns that read and saves its result.
      let renewed = false
      const { outcome } = await (shared ??
        probeInactiveAccount(host, account, runner, signal, async (input) => {
          renewed = true
          pendingUpdates.push({
            ...input,
            selectedAtRead: snapshot.selectedAccountId === account.id,
            ...(isCancelled() ? { limits: null } : {})
          })
          await flushPending()
        }))
      if (outcome?.kind === 'unsupported-runtime') {
        reads.set(
          eligibleIds.filter((id) => reads.get(id) === 'reading'),
          'old-agy'
        )
        break
      }
      if (isCancelled()) {
        break
      }
      if (!outcome || outcome.kind !== 'ok') {
        reads.set([account.id], outcome?.kind === 'sign-in-hold' ? 'sign-in-hold' : 'failed')
      }
      if (!outcome || outcome.kind === 'skipped') {
        continue
      }
      if (shared) {
        reads.handOff(account.id)
        continue
      }
      if (outcome.kind === 'ok' && !renewed) {
        pendingUpdates.push({
          accountId: account.id,
          originalCredentials: account.credentials,
          limits: outcome.limits
        })
      }
      if (outcome.kind === 'ok' && check?.enough(account.id, outcome.limits)) {
        break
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
    reads.finish()
    host.finishCycle(controller)
  }
}
