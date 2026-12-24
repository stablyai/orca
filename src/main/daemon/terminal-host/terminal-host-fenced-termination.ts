import type {
  PtyFencedTerminationRequest,
  PtyFencedTerminationOutcome
} from '../../../shared/terminal/pty/lifecycle/pty-fenced-termination'
import type { Session } from '../sessions/session'
import {
  IdlePtyTeardownRefusal,
  type PosixIdlePtyGuard
} from '../../pty/process-retirement/idle-pty-teardown-refusal'
import type { ClaimedAgentPtyOwnerRegistry } from '../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner'

type FencedTermination =
  | { accepted: false; result: PtyFencedTerminationOutcome }
  | { accepted: true; completion: Promise<PtyFencedTerminationOutcome> }

export type FencedPosixIdleEvidence = {
  shellPids: ReadonlySet<number>
  onCommitting: () => void
}

type FencedTerminationState = {
  sessions: ReadonlyMap<string, Session>
  pendingCreations: ReadonlyMap<string, unknown>
  owners: ClaimedAgentPtyOwnerRegistry
}

/** The refusals that need no process inspection, so an idle check never masks an owner or viewer. */
export function checkTerminalHostFencedTermination(
  request: PtyFencedTerminationRequest,
  deps: FencedTerminationState
): { refusal: PtyFencedTerminationOutcome } | { session: Session } {
  const session = deps.sessions.get(request.id)
  if (!session || !session.isAlive) {
    return { refusal: { outcome: 'already_exited' } }
  }
  if (session.incarnationId !== request.expectedIncarnationId) {
    return { refusal: { outcome: 'refused', reason: 'replaced' } }
  }
  // Pending creates include claim reservation and promotion, before the owner is listed.
  if (deps.pendingCreations.has(request.id)) {
    return { refusal: { outcome: 'refused', reason: 'claimed' } }
  }
  if (request.requireNoAgentOwner && deps.owners.listForPty(request.id).length > 0) {
    return { refusal: { outcome: 'refused', reason: 'claimed' } }
  }
  // Current mains check viewers themselves; this guards older mains and direct callers.
  if (request.requireUnattached && session.hasAttachedClients) {
    return { refusal: { outcome: 'refused', reason: 'attached' } }
  }
  return { session }
}

export function beginTerminalHostFencedTermination(
  request: PtyFencedTerminationRequest,
  deps: FencedTerminationState & {
    kill: (id: string, options: { immediate: true; idleGuard?: PosixIdlePtyGuard }) => Promise<void>
    idleEvidence?: FencedPosixIdleEvidence
  }
): FencedTermination {
  const checked = checkTerminalHostFencedTermination(request, deps)
  if ('refusal' in checked) {
    return { accepted: false, result: checked.refusal }
  }
  const { session } = checked
  const idleCheckSinceMs = request.idleCheckSinceMs ?? Date.now()
  if (request.requireIdle) {
    if (!deps.idleEvidence) {
      return {
        accepted: false,
        result: { outcome: 'refused', reason: 'unverifiable', cause: 'check_failed' }
      }
    }
    if (session.getCommandActivity(idleCheckSinceMs) !== 'idle') {
      return { accepted: false, result: { outcome: 'refused', reason: 'running_work' } }
    }
  }
  try {
    const { idleEvidence } = deps
    const idleGuard = idleEvidence && {
      shellPids: idleEvidence.shellPids,
      verifyIdle: () => {
        if (session.getCommandActivity(idleCheckSinceMs) !== 'idle') {
          throw new IdlePtyTeardownRefusal('running_work')
        }
        idleEvidence.onCommitting()
      }
    }
    // kill reserves the exact Session synchronously, before its first OS probe.
    const completion = deps
      .kill(request.id, idleGuard ? { immediate: true, idleGuard } : { immediate: true })
      .then((): PtyFencedTerminationOutcome =>
        session.isAlive
          ? { outcome: 'refused', reason: 'unverifiable', cause: 'still_running' }
          : { outcome: 'ended' }
      )
      .catch((error: unknown): PtyFencedTerminationOutcome =>
        error instanceof IdlePtyTeardownRefusal
          ? error.reason === 'running_work'
            ? { outcome: 'refused', reason: 'running_work' }
            : { outcome: 'refused', reason: 'unverifiable', cause: 'check_failed' }
          : { outcome: 'refused', reason: 'unverifiable', cause: 'not_confirmed' }
      )
    return { accepted: true, completion }
  } catch {
    return {
      accepted: false,
      result: { outcome: 'refused', reason: 'unverifiable', cause: 'not_confirmed' }
    }
  }
}
