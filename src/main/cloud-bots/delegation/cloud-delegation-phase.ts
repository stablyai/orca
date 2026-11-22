// What a delegation is doing, as a person reads it (DESIGN 3.1). `waiting_host` (the worker finished
// and its result waits for the host that started it) is never shown as a worker failure.
import { DelegationAttempt } from '../../../shared/cloud-bots/bot-delegation-wire'

export type DelegationPhase =
  | 'queued'
  | 'provisioning'
  | 'working'
  | 'waiting_host'
  | 'finished'
  | 'failed'
  | 'stopped'

const TERMINAL = new Set(['succeeded', 'failed', 'timed_out', 'cancelled', 'lost'])

export function isTerminalAttemptState(state: string): boolean {
  return TERMINAL.has(state)
}

/**
 * `attempt` is Sandbox Control's latest word (null before its receipt); `delivered` says whether
 * the host that started it has settled the result (its consume, or this Orca's local settle).
 */
export function delegationPhase(
  attempt: Pick<DelegationAttempt, 'state' | 'consumedGeneration'> | null,
  delivered = attempt?.consumedGeneration !== null && attempt?.consumedGeneration !== undefined
): DelegationPhase {
  if (!attempt) {
    return 'queued'
  }
  switch (attempt.state) {
    case 'accepted':
    case 'provisioning':
      return 'provisioning'
    case 'running':
    case 'reporting':
      return 'working'
    case 'succeeded':
      return delivered ? 'finished' : 'waiting_host'
    case 'cancelled':
      return 'stopped'
    case 'failed':
    case 'timed_out':
    case 'lost':
      return 'failed'
    case 'unknown':
      // A state this build doesn't know is still in flight: the settle waits for one it does.
      return 'working'
  }
}

export const DELEGATION_PHASE_TEXT: Record<DelegationPhase, string> = {
  queued: 'Sent to Orca Cloud; waiting for it to confirm.',
  provisioning: 'Orca Cloud is starting a workspace for the worker.',
  working: 'The worker is running in Orca Cloud.',
  waiting_host:
    'The worker finished in Orca Cloud. Its result is stored there and waits for the computer that started it to come back online.',
  finished: 'The worker finished in Orca Cloud and its result was delivered.',
  failed: 'The worker failed in Orca Cloud.',
  stopped: 'The worker was stopped.'
}

/** The last attempt Orca Cloud reported, read through the wire schema: a newer build's state reads as 'unknown'. */
export function lastDelegationAttempt(
  row: { last_attempt: string | null } | undefined
): DelegationAttempt | null {
  if (!row?.last_attempt) {
    return null
  }
  try {
    const parsed = DelegationAttempt.safeParse(JSON.parse(row.last_attempt))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
