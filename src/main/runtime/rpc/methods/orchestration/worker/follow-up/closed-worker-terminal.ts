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

type PendingOpen = {
  mutationId: string
  /** True once any reopen attempt for this mutationId may have started or failed ambiguously. */
  uncertain: boolean
  /** True once a reopen or live tab check succeeded while other callers still held this entry. */
  hasOpened: boolean
  /** Count of overlapping calls currently inside reopenWorkerTerminal. */
  reopening: number
  /** Count of overlapping calls currently holding this entry. */
  active: number
}

// A resume that failed may still have spawned; its retry keeps the request id so it reconciles that pane.
// Taken before any await, so opens that overlap (desktop and phone) share one request and get one terminal.
const pending = new Map<string, PendingOpen>()

function isBlockedByPending(key: string, entry?: PendingOpen): boolean {
  const current = pending.get(key)
  if (!current) {
    return entry !== undefined
  }
  return (
    (entry !== undefined && current !== entry) ||
    current.uncertain ||
    current.hasOpened ||
    current.reopening > 0
  )
}

function isPreSpawnCheckoutMismatch(error: unknown): boolean {
  return (
    error instanceof OrchestrationError &&
    error.code === 'checkout_identity_changed' &&
    error.data !== null &&
    typeof error.data === 'object' &&
    'effectsApplied' in error.data &&
    error.data.effectsApplied === false
  )
}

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
  if (!(await isOriginalCheckout(runtime, resource))) {
    throw checkoutIdentityChangedError(!isBlockedByPending(resource.id))
  }
  let entry = pending.get(resource.id)
  if (!entry) {
    entry = {
      mutationId: randomUUID(),
      uncertain: false,
      hasOpened: false,
      reopening: 0,
      active: 0
    }
    pending.set(resource.id, entry)
  }
  entry.active += 1
  try {
    const held = await userTabHoldingSession(runtime, session)
    if (held) {
      // An earlier uncertain resume is settled once its conversation reports and no reopen is in flight.
      // Keep the entry until finally drops the last holder so overlapping calls keep sharing mutationId.
      if (entry.reopening === 0) {
        entry.uncertain = false
        entry.hasOpened = true
      }
      return { kind: 'terminal', handle: held }
    }
    // Revalidate immediately before spawning so a checkout swap during lookup cannot resume in a replacement.
    if (!(await isOriginalCheckout(runtime, resource))) {
      throw checkoutIdentityChangedError(!isBlockedByPending(resource.id, entry))
    }
    entry.reopening += 1
    let reopened
    try {
      reopened = await reopenWorkerTerminal(
        runtime.parts.mobileTerminals,
        resource.worktree_id,
        session,
        entry.mutationId,
        undefined,
        {
          recordedInstanceId: resource.worktree_instance_id,
          recordedCreatedAt: resource.created_at
        }
      )
    } catch (error) {
      entry.reopening -= 1
      if (!isPreSpawnCheckoutMismatch(error)) {
        entry.uncertain = true
        throw error
      }
      // Never report effectsApplied=false or clear mutationId while an attempt is uncertain or in flight.
      if (isBlockedByPending(resource.id, entry)) {
        throw checkoutIdentityChangedError(false)
      }
      throw error
    }
    entry.reopening -= 1
    if (reopened && entry.reopening === 0) {
      entry.uncertain = false
      entry.hasOpened = true
    }
    return reopened ? { kind: 'terminal', handle: reopened.handle } : null
  } finally {
    entry.active -= 1
    if (
      pending.get(resource.id) === entry &&
      !entry.uncertain &&
      entry.reopening === 0 &&
      entry.active === 0
    ) {
      pending.delete(resource.id)
    }
  }
}
