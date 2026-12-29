/** A terminal worker Orca closed keeps its conversation; resume it in a terminal of the user's so any client can open it. */

import { randomUUID } from 'node:crypto'
import { isResumableTuiAgent } from '../../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { OrchestrationPartyLocation } from '../../../../../../../shared/orchestration/orchestration-caller-status'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { readWorkerResumeSession } from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { verifyCheckoutIdentity } from '../../../../../orchestration/workers/checkout-identity'
import { userTabHoldingSession } from './worker-follow-up-choice'
import { reopenWorkerTerminal } from './worker-follow-up-placement'

// A resume that failed may still have spawned; its retry keeps the request id so it reconciles that pane.
// Taken before any await, so opens that overlap (desktop and phone) share one request and get one terminal.
const uncertain = new Map<string, string>()

async function isOriginalCheckout(
  runtime: OrcaRuntimeService,
  resource: { worktree_id: string | null; worktree_instance_id?: string | null; created_at: string }
): Promise<boolean> {
  if (!resource.worktree_id) {
    return false
  }
  const workspace = await runtime.parts.catalog
    .showManagedTerminalWorkspace(`id:${resource.worktree_id}`)
    .catch(() => null)
  return (
    verifyCheckoutIdentity({
      recordedInstanceId: resource.worktree_instance_id,
      recordedCreatedAt: resource.created_at,
      workspace
    }) === 'exact'
  )
}

function checkoutIdentityChangedError(noEffects: boolean): OrchestrationError {
  return new OrchestrationError(
    'checkout_identity_changed',
    noEffects
      ? 'The worker checkout changed before reopening; nothing was started.'
      : 'The worker checkout changed before reopening.',
    noEffects ? { effectsApplied: false } : undefined
  )
}

/** Null keeps the lookup's answer: the worker's terminal is still there, or its conversation cannot resume here. */
export async function openClosedWorkerTerminal(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  handle: string
): Promise<OrchestrationPartyLocation | null> {
  const resource = db.workerTerminals.getWorkerTerminalResourceByHandle(handle)
  const session = readWorkerResumeSession(resource)
  if (
    !resource?.worktree_id ||
    !session ||
    !isResumableTuiAgent(session.agent) ||
    (resource.ownership_state !== 'released' && resource.release_state !== 'released') ||
    // An issued handle outlives its pane; only a connected PTY means the terminal is still there.
    runtime.parts.records.getLiveTerminalPaneKey(handle) !== null
  ) {
    return null
  }
  const hadUncertain = uncertain.has(resource.id)
  if (!(await isOriginalCheckout(runtime, resource))) {
    throw checkoutIdentityChangedError(!hadUncertain)
  }
  const mutationId = uncertain.get(resource.id) ?? randomUUID()
  uncertain.set(resource.id, mutationId)
  const held = await userTabHoldingSession(runtime, session)
  if (held) {
    // An earlier uncertain resume is settled once its conversation reports.
    uncertain.delete(resource.id)
    return { kind: 'terminal', handle: held }
  }
  // Revalidate immediately before spawning so a checkout swap during lookup cannot resume in a replacement.
  if (!(await isOriginalCheckout(runtime, resource))) {
    if (!hadUncertain) {
      uncertain.delete(resource.id)
    }
    throw checkoutIdentityChangedError(!hadUncertain)
  }
  let reopened
  try {
    reopened = await reopenWorkerTerminal(
      runtime.parts.mobileTerminals,
      resource.worktree_id,
      session,
      mutationId,
      undefined,
      {
        recordedInstanceId: resource.worktree_instance_id,
        recordedCreatedAt: resource.created_at
      }
    )
  } catch (error) {
    if (
      error instanceof OrchestrationError &&
      error.code === 'checkout_identity_changed' &&
      error.data !== null &&
      typeof error.data === 'object' &&
      'effectsApplied' in error.data &&
      error.data.effectsApplied === false
    ) {
      uncertain.delete(resource.id)
    }
    throw error
  }
  uncertain.delete(resource.id)
  return reopened ? { kind: 'terminal', handle: reopened.handle } : null
}
