import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { isTelemetryEnabled, onTelemetryOptIn, track } from '../../../telemetry/client'
import { legacyJournalRetirementSchema } from '../../../../shared/telemetry/schemas/telemetry-legacy-journal-retirement-schema'
import type { LegacyJournalRetirementClaimParams } from '../../../../shared/remote-runtime/protocol/legacy-journal-retirement-relay'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'

const claimSchema = lazyZodSchema(() => z.strictObject({ receipt: z.uuid(), event: z.unknown() }))
let consumer: string | undefined
const decisions = new Map<string, boolean>()

function acceptClaim(event: unknown, canCapture: () => boolean): boolean {
  if (!canCapture() || !isTelemetryEnabled()) {
    return false
  }
  const parsed = legacyJournalRetirementSchema.safeParse(event)
  try {
    return parsed.success && track('legacy_journal_retirement', parsed.data)
  } catch {
    return false
  }
}

function recordClaimDecision(
  runtimeId: string,
  { receipt, event }: { receipt: string; event: unknown },
  canCapture: () => boolean
): boolean {
  const key = `${runtimeId}:${receipt}`
  const known = decisions.get(key)
  if (known !== undefined) {
    return known
  }
  const accepted = acceptClaim(event, canCapture)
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
  let latestRuntimeId: string | undefined
  let pendingRuntimeId: string | undefined
  const current = (): boolean => !closed && isCurrent()
  const stop = (): void => {
    stopWaiting?.()
    stopWaiting = undefined
  }
  const tryClaim = async (): Promise<void> => {
    if (claiming || !current() || !pendingRuntimeId || !isTelemetryEnabled()) {
      return
    }
    const runtimeId = pendingRuntimeId
    const consumerId = (consumer ??= randomUUID())
    pendingRuntimeId = undefined
    claiming = true
    let retry = false
    try {
      const claim = claimSchema.safeParse(await request(runtimeId, { consumer: consumerId }))
      if (claim.success) {
        const accepted = recordClaimDecision(runtimeId, claim.data, current)
        await request(runtimeId, {
          consumer: consumerId,
          result: { receipt: claim.data.receipt, accepted }
        })
        retry = !accepted
      }
    } catch {
      // A guard rejection or lost reply can be retried on opt-in or reconnect.
      retry = true
    } finally {
      claiming = false
      if (pendingRuntimeId) {
        void tryClaim()
      } else if (retry) {
        pendingRuntimeId = runtimeId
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
      stopWaiting ??= onTelemetryOptIn(() => {
        pendingRuntimeId ??= latestRuntimeId
        void tryClaim()
      })
      void tryClaim()
    },
    close: () => {
      closed = true
      stop()
    }
  }
}
