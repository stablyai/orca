import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  isTelemetryEnabled,
  onTelemetryAvailable,
  trackLegacyJournalRetirement
} from '../../../telemetry/client'
import { hasTelemetrySessionBudget, reserveBurstToken } from '../../../telemetry/burst-cap'
import {
  legacyJournalRetirementSchema,
  legacyJournalRetirementTelemetrySchema
} from '#shared/telemetry/schemas/telemetry-legacy-journal-retirement-schema'
import type { LegacyJournalRetirementClaimParams } from '#shared/remote-runtime/protocol/legacy-journal-retirement-relay'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

const claimSchema = lazyZodSchema(() =>
  z.strictObject({
    receipt: z.uuid(),
    event: z.unknown(),
    hostAppVersion: z.unknown().optional()
  })
)
const CLAIM_RETRY_MS = 60_000
let consumer: string | undefined
const decisions = new Map<string, boolean>()

function canAcceptSessionTelemetry(): boolean {
  return hasTelemetrySessionBudget() && isTelemetryEnabled()
}

function acceptClaim(event: unknown, hostAppVersion: unknown, canCapture: () => boolean): boolean {
  if (!canCapture() || !canAcceptSessionTelemetry()) {
    return false
  }
  const base = legacyJournalRetirementSchema.safeParse(event)
  if (!base.success) {
    return false
  }
  const parsed = legacyJournalRetirementTelemetrySchema.safeParse({
    ...base.data,
    runtime: 'remote',
    ...(hostAppVersion !== undefined ? { host_app_version: hostAppVersion } : {})
  })
  if (!parsed.success) {
    return false
  }
  try {
    const outcome = trackLegacyJournalRetirement(parsed.data)
    // Deliberately skipped routine reports are still consumed so the remote host commits and never retries.
    return outcome === 'tracked' || outcome === 'routine_skipped'
  } catch {
    return false
  }
}

function recordClaimDecision(
  runtimeId: string,
  { receipt, event, hostAppVersion }: { receipt: string; event: unknown; hostAppVersion?: unknown },
  canCapture: () => boolean
): boolean {
  const key = `${runtimeId}:${receipt}`
  const known = decisions.get(key)
  if (known !== undefined) {
    return known
  }
  const accepted = acceptClaim(event, hostAppVersion, canCapture)
  decisions.set(key, accepted)
  if (decisions.size > 1024) {
    decisions.delete(decisions.keys().next().value!)
  }
  return accepted
}

export function observeRemoteLegacyJournalRetirement(
  request: (runtimeId: string, params: LegacyJournalRetirementClaimParams) => Promise<unknown>,
  isCurrent: () => boolean
): { available: (runtimeId: string) => void; close: () => void } {
  let stopWaiting: (() => void) | undefined
  let closed = false
  let claiming = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let paused: { runtimeId: string; until: number } | undefined
  let latestRuntimeId: string | undefined
  let pendingRuntimeId: string | undefined
  const current = (): boolean => !closed && isCurrent()
  const stop = (): void => {
    stopWaiting?.()
    stopWaiting = undefined
  }
  const tryClaim = async (): Promise<void> => {
    if (claiming || !current() || !pendingRuntimeId) {
      return
    }
    const runtimeId = pendingRuntimeId
    if (
      paused?.runtimeId === runtimeId &&
      (paused.until === Infinity ? !canAcceptSessionTelemetry() : performance.now() < paused.until)
    ) {
      return
    }
    clearTimeout(retryTimer)
    retryTimer = undefined
    const admission = isTelemetryEnabled() ? reserveBurstToken('legacy_journal_retirement') : true
    const consumerId = (consumer ??= randomUUID())
    const until = typeof admission === 'number' ? performance.now() + admission : Infinity
    paused = typeof admission === 'function' ? undefined : { runtimeId, until }
    pendingRuntimeId = undefined
    claiming = true
    let retry = false
    let awaitingClaim = typeof admission === 'function'
    try {
      if (typeof admission !== 'function') {
        await request(runtimeId, { consumer: consumerId, notAccepting: admission })
        retry = true
      } else {
        const response = await request(runtimeId, { consumer: consumerId })
        awaitingClaim = false
        const claim = claimSchema.safeParse(response)
        // Return the reserved slot immediately before the synchronous capture charges it.
        admission()
        if (claim.success) {
          const accepted = recordClaimDecision(runtimeId, claim.data, current)
          const unavailable = !accepted && !canAcceptSessionTelemetry()
          if (unavailable) {
            paused = { runtimeId, until: Infinity }
          }
          await request(runtimeId, {
            consumer: consumerId,
            notAccepting: unavailable ? true : undefined,
            result: { receipt: claim.data.receipt, accepted }
          })
          retry = !accepted
        }
      }
    } catch {
      // A lost claim or timed refusal may leave the host unaware it needs to wake us.
      retry = true
      if (current() && (typeof admission === 'number' || (awaitingClaim && isTelemetryEnabled()))) {
        const now = performance.now()
        const retryAt = awaitingClaim ? now + CLAIM_RETRY_MS : until
        paused = { runtimeId, until: retryAt }
        retryTimer = setTimeout(
          () => {
            retryTimer = undefined
            paused = undefined
            void tryClaim()
          },
          Math.max(1, Math.ceil(retryAt - now))
        )
        retryTimer.unref()
      }
    } finally {
      if (typeof admission === 'function') {
        admission()
      }
      claiming = false
      if (pendingRuntimeId) {
        void tryClaim()
      } else if (retry) {
        pendingRuntimeId = runtimeId
        if (typeof admission === 'function' && !canAcceptSessionTelemetry()) {
          void tryClaim()
        }
      } else {
        stop()
      }
    }
  }
  return {
    available: (runtimeId) => {
      if (!current()) {
        return
      }
      pendingRuntimeId = latestRuntimeId = runtimeId
      stopWaiting ??= onTelemetryAvailable(() => {
        pendingRuntimeId ??= latestRuntimeId
        void tryClaim()
      })
      void tryClaim()
    },
    close: () => {
      closed = true
      clearTimeout(retryTimer)
      stop()
    }
  }
}
