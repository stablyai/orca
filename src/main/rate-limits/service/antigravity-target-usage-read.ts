import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import type {
  AntigravityTargetUsageRead,
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../wsl/discovery/wsl-default-distro'
import type { AntigravityAccountUsageRecorder } from '../providers/antigravity/antigravity-account-usage'
import {
  beforeUsage,
  fetchAntigravityReadingForTarget,
  finishAccountRead,
  readAntigravitySnapshotDecision,
  stampAttributedAntigravityReading,
  trackAntigravityUnreadableUsageResult,
  unattributedAntigravityReading
} from './antigravity-reading-fetch'
import type { AntigravityUsageProxySettings } from '../providers/antigravity/antigravity-usage-proxy-env'

// Covers WSL credential gate (8 s) + version probe (5 s) + agy /usage timeout (30 s).
const ANTIGRAVITY_TARGET_USAGE_READ_TIMEOUT_MS = 45_000

const EMPTY_READ: AntigravityTargetUsageRead = { reading: null, accounts: [] }

type AntigravityTargetUsageFlight = {
  controller: AbortController
  promise: Promise<AntigravityTargetUsageRead>
  supersededBy: Promise<AntigravityTargetUsageRead> | null
}

export type AntigravityTargetUsageExecutionContext = {
  target: RateLimitRuntimeTarget
  targetKey: string
  explicit: boolean
  providerSignal: AbortSignal
  isStoppedOrDisabled: () => boolean
  getLiveFetchTarget: () => RateLimitRuntimeTarget
  getLiveGeneration: () => number
  isLiveLaneFetching: () => boolean
  waitForLiveLaneIdle: () => Promise<void>
  shouldRefreshLiveLaneNow: () => boolean
  fetchLiveLane: (force: boolean) => Promise<void>
  readLiveLaneSnapshot: () => AntigravityTargetUsageRead
  hasLoadedAccounts?: () => boolean
  onAccountsObserved?: (hasAccounts: boolean) => void
  recorder: AntigravityAccountUsageRecorder | null
  networkProxySettings?: AntigravityUsageProxySettings
}

/** Rejects at the signal's deadline while removing the listener once the race settles. */
export function raceDeadline<T>(
  promise: Promise<T> | undefined,
  signal: AbortSignal
): Promise<T | undefined> {
  if (signal.aborted) {
    return Promise.reject(signal.reason)
  }
  let onAbort: (() => void) | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  return Promise.race([promise ?? Promise.resolve(undefined), deadline]).finally(() => {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort)
    }
  })
}

export async function resolveNormalizedAntigravityTargetKey(
  target: RateLimitRuntimeTarget,
  signal: AbortSignal
): Promise<string> {
  if (target.runtime !== 'wsl') {
    return 'host'
  }
  const trimmed = target.wslDistro?.trim()
  if (trimmed) {
    return `wsl:${trimmed.toLowerCase()}`
  }
  const resolved = await raceDeadline(resolveWslDefaultDistro(), signal).catch(() => null)
  return resolved && resolved !== UNRESOLVED_WSL_DEFAULT
    ? `wsl:${resolved.trim().toLowerCase()}`
    : localAccountRuntimeTargetKey(target)
}

async function tryReuseLiveLane(
  ctx: AntigravityTargetUsageExecutionContext,
  combinedSignal: AbortSignal,
  isAborted: () => boolean
): Promise<AntigravityTargetUsageRead | null> {
  if (!(await isSameResolvedWslDistro(ctx.targetKey, ctx.getLiveFetchTarget(), combinedSignal))) {
    return null
  }
  if (isAborted()) {
    return EMPTY_READ
  }
  const beforeSnapshot = ctx.readLiveLaneSnapshot()
  const beforeConcreteKey = concreteReadingTargetKey(beforeSnapshot.reading)
  if (beforeConcreteKey !== null && beforeConcreteKey !== ctx.targetKey) {
    return null
  }
  const liveGen = ctx.getLiveGeneration()
  if (ctx.isLiveLaneFetching()) {
    const wait = ctx.explicit ? ctx.fetchLiveLane(true) : ctx.waitForLiveLaneIdle()
    await raceDeadline(wait, combinedSignal).catch(() => {})
  } else if (ctx.explicit || ctx.shouldRefreshLiveLaneNow()) {
    await raceDeadline(ctx.fetchLiveLane(ctx.explicit), combinedSignal).catch(() => {})
  }
  if (isAborted()) {
    return EMPTY_READ
  }
  const afterSnapshot = ctx.readLiveLaneSnapshot()
  const afterConcreteKey = concreteReadingTargetKey(afterSnapshot.reading)
  const stillSameTarget =
    ctx.getLiveGeneration() === liveGen &&
    (await isSameResolvedWslDistro(ctx.targetKey, ctx.getLiveFetchTarget(), combinedSignal))
  if (!stillSameTarget || (afterConcreteKey !== null && afterConcreteKey !== ctx.targetKey)) {
    return null
  }
  if (afterSnapshot.accounts.length > 0) {
    ctx.onAccountsObserved?.(true)
  }
  return afterSnapshot
}

export async function executeAntigravityTargetUsageRead(
  ctx: AntigravityTargetUsageExecutionContext,
  flightSignal: AbortSignal
): Promise<AntigravityTargetUsageRead> {
  const timeoutSignal = AbortSignal.timeout(ANTIGRAVITY_TARGET_USAGE_READ_TIMEOUT_MS)
  const combinedSignal = AbortSignal.any([timeoutSignal, ctx.providerSignal, flightSignal])
  const isAborted = (): boolean => flightSignal.aborted || ctx.isStoppedOrDisabled()
  if (isAborted()) {
    return EMPTY_READ
  }
  // Reuse the desktop's own Antigravity lane only when target, generation, and cached provenance all match.
  const reused = await tryReuseLiveLane(ctx, combinedSignal, isAborted)
  if (reused) {
    return reused
  }

  const decision = ctx.recorder
    ? await readAntigravitySnapshotDecision(
        ctx.target,
        ctx.targetKey,
        () => raceDeadline(ctx.recorder!.readSnapshot(ctx.target, combinedSignal), combinedSignal),
        { hasLoadedAccounts: ctx.hasLoadedAccounts?.() ?? false }
      )
    : null
  if (isAborted()) {
    return EMPTY_READ
  }
  if (timeoutSignal.aborted) {
    return timeoutErrorRead()
  }
  if (decision?.snapshot) {
    ctx.onAccountsObserved?.(decision.snapshot.accounts.length > 0)
  }
  if (decision?.unconfirmed) {
    return { reading: decision.unconfirmed, accounts: decision.snapshot?.accounts ?? [] }
  }
  const isStillValid = () => !isAborted() && !timeoutSignal.aborted
  const read =
    ctx.recorder && decision?.snapshot
      ? {
          ...decision.snapshot,
          readDirect: ctx.target.runtime === 'wsl' ? decision.snapshot.readDirect : undefined,
          recorder: ctx.recorder,
          isStillValid
        }
      : null
  const rawReading = await raceDeadline(
    fetchAntigravityReadingForTarget({
      signal: combinedSignal,
      beforeUsage: beforeUsage(read),
      target: ctx.target,
      targetKey: ctx.targetKey,
      networkProxySettings: ctx.networkProxySettings,
      refreshProxy: ctx.explicit,
      isStillValid
    }),
    combinedSignal
  ).catch(() => null)
  if (isAborted()) {
    return EMPTY_READ
  }
  if (timeoutSignal.aborted) {
    return timeoutErrorRead()
  }
  if (!rawReading) {
    return EMPTY_READ
  }
  if (!read) {
    if (ctx.recorder && decision?.accountsUnreadable) {
      trackAntigravityUnreadableUsageResult(ctx.target.runtime, rawReading)
      return {
        reading: unattributedAntigravityReading(rawReading, ctx.targetKey),
        accounts: []
      }
    }
    return { reading: rawReading, accounts: decision?.snapshot?.accounts ?? [] }
  }
  let finish: Awaited<ReturnType<AntigravityAccountUsageRecorder['finish']>>
  try {
    finish =
      (await raceDeadline(
        finishAccountRead(read, ctx.target, rawReading, combinedSignal),
        combinedSignal
      )) ?? null
  } catch (error) {
    if (isAborted()) {
      return EMPTY_READ
    }
    if (timeoutSignal.aborted) {
      return timeoutErrorRead()
    }
    // Keep unverified quota hidden and surface a transient error so the caller backs off instead of 5s-retrying.
    return { reading: antigravityTargetUsageReadError(error), accounts: [] }
  }
  if (isAborted()) {
    return EMPTY_READ
  }
  // Never pair an unverified reading with pre-fetch accounts; a concurrent switch may have changed logins.
  if (!finish && !read.login) {
    return { reading: rawReading, accounts: decision?.snapshot?.accounts ?? [] }
  }
  if (!finish || finish.switched) {
    return { reading: null, accounts: finish?.accounts ?? [], switched: true }
  }
  ctx.onAccountsObserved?.(finish.accounts.length > 0)
  return {
    reading: stampAttributedAntigravityReading(rawReading, ctx.target, finish.account),
    accounts: finish.accounts
  }
}

function concreteReadingTargetKey(reading: ProviderRateLimits | null): string | null {
  if (!reading) {
    return null
  }
  const account = reading.usageMetadata?.readingAccount
  if (account?.runtime === 'host') {
    return 'host'
  }
  if (account?.runtime === 'wsl' && account.wslDistro?.trim()) {
    return `wsl:${account.wslDistro.trim().toLowerCase()}`
  }
  const provenance = reading.usageMetadata?.authProvenance?.trim().toLowerCase()
  if (!provenance) {
    return null
  }
  if (provenance === 'host' || provenance.startsWith('host:')) {
    return 'host'
  }
  if (provenance.startsWith('wsl:')) {
    const distro = provenance.slice('wsl:'.length).split(':')[0]?.trim()
    return distro ? `wsl:${distro}` : null
  }
  return null
}

async function isSameResolvedWslDistro(
  targetKey: string,
  liveFetchTarget: RateLimitRuntimeTarget,
  signal: AbortSignal
): Promise<boolean> {
  if (!targetKey.startsWith('wsl:') || targetKey === 'wsl:' || liveFetchTarget.runtime !== 'wsl') {
    return false
  }
  const liveKey = await resolveNormalizedAntigravityTargetKey(liveFetchTarget, signal)
  return liveKey === targetKey
}

function timeoutErrorRead(): AntigravityTargetUsageRead {
  return {
    reading: antigravityTargetUsageReadError(new Error('Antigravity usage read timed out.')),
    accounts: []
  }
}

export function antigravityTargetUsageReadError(error: unknown): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: errorMessage(error),
    status: 'error'
  }
}

/** Coalesces concurrent target reads per normalized target key and aborts superseded flights immediately. */
export class AntigravityTargetUsageCoordinator {
  private readonly inFlight = new Map<string, AntigravityTargetUsageFlight>()

  run(
    targetKey: string,
    explicit: boolean,
    execute: (signal: AbortSignal) => Promise<AntigravityTargetUsageRead>
  ): Promise<AntigravityTargetUsageRead> {
    const existing = this.inFlight.get(targetKey)
    if (existing && !explicit) {
      return existing.promise
    }

    const controller = new AbortController()
    const deferred = Promise.withResolvers<AntigravityTargetUsageRead>()
    const flight: AntigravityTargetUsageFlight = {
      controller,
      promise: deferred.promise,
      supersededBy: null
    }
    this.inFlight.set(targetKey, flight)

    if (existing) {
      existing.supersededBy = deferred.promise
      existing.controller.abort()
    }

    const cleanup = (): void => {
      if (this.inFlight.get(targetKey) === flight) {
        this.inFlight.delete(targetKey)
      }
    }

    let raw: Promise<AntigravityTargetUsageRead>
    try {
      raw = execute(controller.signal)
    } catch (error) {
      raw = Promise.reject(error)
    }

    void raw
      .finally(cleanup)
      .then(
        (result) => (flight.supersededBy ? flight.supersededBy : result),
        () => (flight.supersededBy ? flight.supersededBy : EMPTY_READ)
      )
      .then(
        (resolved) => deferred.resolve(resolved),
        () => deferred.resolve(EMPTY_READ)
      )

    return deferred.promise
  }

  abortAll(): void {
    const flights = [...this.inFlight.values()]
    this.inFlight.clear()
    for (const flight of flights) {
      flight.controller.abort()
    }
  }
}
