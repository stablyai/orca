import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import type {
  AntigravityAccountUsage,
  AntigravityTargetUsageRead,
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../wsl/discovery/wsl-default-distro'
import type { AntigravityAccountUsageRecorder } from '../providers/antigravity/antigravity-account-usage'
import {
  fetchAntigravityReadingForTarget,
  stampAttributedAntigravityReading
} from './antigravity-reading-fetch'
import { toErrorMessage } from './service-types'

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
  getLiveSwitches: () => number
  isLiveLaneFetching: () => boolean
  waitForLiveLaneIdle: () => Promise<void>
  shouldRefreshLiveLaneNow: () => boolean
  fetchLiveLane: (force: boolean) => Promise<void>
  readLiveLaneSnapshot: () => AntigravityTargetUsageRead
  recorder: AntigravityAccountUsageRecorder | null
  networkProxySettings?: NetworkProxySettings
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
  if (await isSameResolvedWslDistro(ctx.targetKey, ctx.getLiveFetchTarget(), combinedSignal)) {
    if (isAborted()) {
      return EMPTY_READ
    }
    const beforeSnapshot = ctx.readLiveLaneSnapshot()
    const beforeConcreteKey = concreteReadingTargetKey(beforeSnapshot.reading)
    if (beforeConcreteKey === null || beforeConcreteKey === ctx.targetKey) {
      const liveGen = ctx.getLiveGeneration()
      const liveSwitches = ctx.getLiveSwitches()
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
      // A lane that dropped a switched reading already spent its one re-read on this target; never read a third time.
      const laneRead = ctx.getLiveGeneration() === liveGen || ctx.getLiveSwitches() !== liveSwitches
      const stillSameTarget =
        laneRead &&
        (await isSameResolvedWslDistro(ctx.targetKey, ctx.getLiveFetchTarget(), combinedSignal))
      if (stillSameTarget && (afterConcreteKey === null || afterConcreteKey === ctx.targetKey)) {
        // A lane left pending after its last re-read has no result to cache yet.
        return afterSnapshot.reading?.status === 'fetching'
          ? { reading: null, accounts: afterSnapshot.accounts, switched: true }
          : afterSnapshot
      }
    }
  }

  const beforeSnapshot = ctx.recorder
    ? await raceDeadline(
        ctx.recorder.readSnapshot(ctx.target, combinedSignal),
        combinedSignal
      ).catch(() => null)
    : null
  if (isAborted()) {
    return EMPTY_READ
  }
  if (timeoutSignal.aborted) {
    return timeoutErrorRead()
  }
  const rawReading = await raceDeadline(
    fetchAntigravityReadingForTarget({
      signal: combinedSignal,
      target: ctx.target,
      targetKey: ctx.targetKey,
      networkProxySettings: ctx.networkProxySettings,
      isStillValid: () => !isAborted() && !timeoutSignal.aborted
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
  if (!ctx.recorder || !beforeSnapshot?.login) {
    return { reading: rawReading, accounts: beforeSnapshot?.accounts ?? [] }
  }
  let finish: Awaited<ReturnType<AntigravityAccountUsageRecorder['finish']>>
  try {
    finish =
      (await raceDeadline(
        ctx.recorder.finish(ctx.target, beforeSnapshot.login, rawReading, combinedSignal),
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
  if (!finish) {
    return { reading: null, accounts: [], switched: true }
  }
  if (finish.switched) {
    return { reading: null, accounts: finish.accounts ?? [], switched: true }
  }
  return {
    reading: finish.account
      ? stampAttributedAntigravityReading(rawReading, ctx.target, finish.account)
      : rawReading,
    accounts: finish.accounts ?? []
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
    error: toErrorMessage(error),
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

export type { AntigravityAccountUsage }
