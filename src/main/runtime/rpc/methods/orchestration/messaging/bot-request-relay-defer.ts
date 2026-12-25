import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { StructuredAgentSessionRequestFailure } from '../../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import {
  getBotModelRelayController,
  subscribeBotModelRelayClaimEnded
} from '../../../../../bots/bot-model-relay-registry'

const MAX_DEFERRED_RELAY_FAILURES = 256

type DeferredEntry = {
  runtime: OrcaRuntimeService
  failure: StructuredAgentSessionRequestFailure
  settle: (
    runtime: OrcaRuntimeService,
    failure: StructuredAgentSessionRequestFailure
  ) => Promise<void>
}

const deferredRelayFailures = new Map<string, DeferredEntry>()
let stopDeferredRelayListener: (() => void) | null = null

function ensureDeferredRelayListener(): void {
  if (stopDeferredRelayListener) {
    return
  }
  stopDeferredRelayListener = subscribeBotModelRelayClaimEnded((event) => {
    const ids = new Set([event.failedTurnId, ...event.aliases])
    const matched: DeferredEntry[] = []
    for (const [key, entry] of deferredRelayFailures) {
      if (entry.failure.sessionId === event.sessionId && ids.has(entry.failure.id)) {
        deferredRelayFailures.delete(key)
        matched.push(entry)
      }
    }
    if (deferredRelayFailures.size === 0) {
      stopDeferredRelayListener?.()
      stopDeferredRelayListener = null
    }
    for (const entry of matched) {
      void entry
        .settle(entry.runtime, entry.failure)
        .catch((error: unknown) =>
          console.warn('[bots] settling deferred request failure after relay abort failed', error)
        )
    }
  })
}

/** Retains a deferred request failure while a network hold is pending so an abort still settles it.
 *  Returns true when the claim already aborted before registration and should settle immediately. */
export function deferBotRequestFailureForRelay(
  runtime: OrcaRuntimeService,
  failure: StructuredAgentSessionRequestFailure,
  settle: DeferredEntry['settle']
): boolean {
  const relay = getBotModelRelayController()
  if (!relay || relay.nextSendForTurn(failure.sessionId, failure.id)) {
    return false
  }
  if (!relay.isTurnDeferred(failure.sessionId, failure.id)) {
    return true
  }
  const key = `${failure.sessionId}:${failure.id}`
  if (
    deferredRelayFailures.size >= MAX_DEFERRED_RELAY_FAILURES &&
    !deferredRelayFailures.has(key)
  ) {
    const oldest = deferredRelayFailures.keys().next().value
    if (oldest !== undefined) {
      deferredRelayFailures.delete(oldest)
    }
  }
  deferredRelayFailures.set(key, { runtime, failure, settle })
  ensureDeferredRelayListener()
  return false
}
