import { ANTIGRAVITY_CLI_LOGIN_ID } from '#shared/agent-accounts/antigravity/antigravity-cli-login'
import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import type {
  AntigravityAccountUsage,
  InactiveAntigravityReadStatus,
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'
import type { InactiveAntigravityUsageRecordInput } from '../../antigravity/accounts/native-account-inactive-usage'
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

export type InactiveAntigravityQueueHost = {
  state: {
    inFlight: Promise<void> | null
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
  publishCliLogin: (limits: ProviderRateLimits) => void
  publishReadStatus: () => void
}

export const canRunPass = (
  h: InactiveAntigravityQueueHost,
  r: AntigravityAccountUsageRecorder | null
): r is AntigravityAccountUsageRecorder =>
  supportsInactiveAntigravityUsageOnPlatform() &&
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
  onlyId?: string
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
    let only = onlyId
    for (let runForce = force; !host.isStopped(); runForce = true, only = undefined) {
      const currentRecorder = host.recorder()
      if (!canRunPass(host, currentRecorder)) {
        break
      }
      await runInactiveAntigravityPass(host, currentRecorder, runForce, only)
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

/** Reads only the computer's own login. A pass already running may have looked before the login could be
 *  read, so this one follows it. */
export async function readCliLoginUsage(host: InactiveAntigravityQueueHost): Promise<void> {
  await host.state.inFlight?.catch(() => {})
  await startInactiveAntigravityFetch(host, false, ANTIGRAVITY_CLI_LOGIN_ID)
}

async function runInactiveAntigravityPass(
  host: InactiveAntigravityQueueHost,
  recorder: AntigravityAccountUsageRecorder,
  force: boolean,
  onlyId?: string
): Promise<void> {
  const target = host.target()
  const targetKey = localAccountRuntimeTargetKey(target)
  if (await isAntigravityUsageRuntimeUnsupported(targetKey)) {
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
    const currentIds = new Set(snapshot.accounts.map((a) => a.id))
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
    const eligible = snapshot.accounts.filter((account) => {
      if (
        account.id === skipActiveId ||
        (!account.profile && AGY_HOST_SELECTION.hasTrackedProcess(account.id))
      ) {
        return false
      }
      if (!account.profile && !isEligibleInactiveAntigravityCredential(account.credentials)) {
        unsupportedSignIns.push(account.id)
        return false
      }
      if (onlyId && account.id !== onlyId) {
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
    const eligibleIds = eligible.map((account) => account.id)
    reads.keepOnly(currentIds, unsupportedSignIns)
    reads.markReading(eligibleIds)
    const runner =
      eligible.length === 0
        ? null
        : await prepareInactiveRunner(host, signal, isCancelled, (status) =>
            reads.set(eligibleIds, status)
          )
    if (!runner) {
      return
    }

    let staggerNext = false
    for (const account of eligible) {
      if (isCancelled()) {
        break
      }
      if (!account.profile && AGY_HOST_SELECTION.hasTrackedProcess(account.id)) {
        reads.set([account.id], null)
        continue
      }
      if (staggerNext) {
        await delayUnlessAborted(INACTIVE_ANTIGRAVITY_PROBE_STAGGER_MS, signal)
      }
      if (isCancelled() || (await waitActiveIdle())) {
        break
      }
      if (!account.profile && AGY_HOST_SELECTION.hasTrackedProcess(account.id)) {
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
      // The computer may have slept since the pass began.
      if (account.readBefore !== undefined && Date.now() >= account.readBefore) {
        reads.set([account.id], null)
        continue
      }
      staggerNext = true
      // Why: a switch check already reading this account owns that read and saves its result.
      let renewed = false
      const { outcome } = await (shared ??
        probeInactiveAccount(host, account, runner, signal, async (input) => {
          // Orca never changes the computer's login; its read starts only when agy won't renew it.
          if (account.id === ANTIGRAVITY_CLI_LOGIN_ID) {
            return
          }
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
      if (outcome.kind === 'ok' && account.id === ANTIGRAVITY_CLI_LOGIN_ID) {
        const usageMetadata = {
          ...outcome.limits.usageMetadata,
          account: { id: null, email: account.email }
        }
        reads.put(account.id, null)
        host.publishCliLogin({ ...outcome.limits, usageMetadata })
        continue
      }
      if (outcome.kind === 'ok' && !renewed) {
        pendingUpdates.push({
          accountId: account.id,
          originalCredentials: account.credentials,
          ...(account.profile && { profile: account.profile }),
          limits: outcome.limits
        })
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
