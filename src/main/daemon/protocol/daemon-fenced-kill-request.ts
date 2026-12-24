import {
  isPtyFencedTerminationOutcome,
  type PtyFencedTerminationOutcome,
  type PtyFencedTerminationRequest
} from '../../../shared/terminal/pty/lifecycle/pty-fenced-termination'
import type { KillRequest } from './daemon-rpc-contract'
import {
  FENCED_TERMINATION_PROTOCOL_VERSION,
  IDLE_FENCED_TERMINATION_PROTOCOL_VERSION
} from './daemon-protocol-version'

export function supportsDaemonFencedTermination(protocol: number, requireIdle?: true): boolean {
  // Windows shells can hold unobservable in-process work (e.g. thread jobs) and lack an atomic job idle fence.
  if (requireIdle && process.platform === 'win32') {
    return false
  }
  return (
    protocol >=
    (requireIdle ? IDLE_FENCED_TERMINATION_PROTOCOL_VERSION : FENCED_TERMINATION_PROTOCOL_VERSION)
  )
}

export function daemonFencedKillPayload(
  request: PtyFencedTerminationRequest,
  protocol: number
): KillRequest['payload'] | undefined {
  if (!supportsDaemonFencedTermination(protocol, request.requireIdle)) {
    return undefined
  }
  const {
    id: sessionId,
    requireNoAgentOwner,
    requireUnattached,
    requireIdle,
    idleCheckSinceMs,
    expectedIncarnationId
  } = request
  return {
    sessionId,
    immediate: true,
    requireNoAgentOwner,
    requireUnattached,
    expectedIncarnationId,
    ...(requireIdle ? { requireIdle, idleCheckSinceMs } : {})
  }
}

export async function executeDaemonFencedKill(
  request: PtyFencedTerminationRequest,
  protocol: number,
  deps: {
    withLock: <T>(id: string, fn: () => Promise<T>) => Promise<T>
    currentIncarnation: (id: string) => string | undefined
    ensureConnected: () => Promise<void>
    sendKill: (payload: KillRequest['payload']) => Promise<unknown>
    completeShutdown: (id: string) => Promise<void>
  }
): Promise<PtyFencedTerminationOutcome> {
  const payload = daemonFencedKillPayload(request, protocol)
  if (!payload) {
    return { outcome: 'refused', reason: 'unsupported' }
  }
  const { id, expectedIncarnationId } = request
  let answered = false
  try {
    return await deps.withLock(id, async () => {
      const incarnationBeforeKill = deps.currentIncarnation(id)
      await deps.ensureConnected()
      const result = await deps.sendKill(payload)
      answered = true
      if (!isPtyFencedTerminationOutcome(result)) {
        return { outcome: 'refused', reason: 'unverifiable', cause: 'not_confirmed' }
      }
      const currentIncarnationId = deps.currentIncarnation(id)
      if (
        (result.outcome === 'ended' || result.outcome === 'already_exited') &&
        (incarnationBeforeKill === undefined || incarnationBeforeKill === expectedIncarnationId) &&
        (currentIncarnationId === undefined || currentIncarnationId === expectedIncarnationId)
      ) {
        // Exit may clear the incarnation first; hold the spawn lock through removal to protect replacement sessions.
        await deps.completeShutdown(id)
      }
      return result
    })
  } catch {
    return {
      outcome: 'refused',
      reason: 'unverifiable',
      cause: answered ? 'not_confirmed' : 'host_no_answer'
    }
  }
}
