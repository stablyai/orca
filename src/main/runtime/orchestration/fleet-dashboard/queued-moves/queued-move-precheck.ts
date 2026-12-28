import type { OrchestrationWorkerServer } from '../../federation/environment-transport'
import { hostMayUseCoordinatorAccounts } from '../../worker-accounts/worker-account-trust'
import { readServerLease } from '../../db/federation/federation-lease-store'
import { drainingHostIds } from '../../db/hosts/host-drain-store'
import {
  MOVE_TO_HERE,
  type MoveSource
} from '../../../rpc/methods/orchestration/worker/move/worker-move-plan'
import {
  resumeCandidates,
  takeResumeRefusal,
  type ResumeHost
} from '../../../rpc/methods/orchestration/worker/move/resume-candidates'
import { COORDINATOR_HOST_ID } from '#shared/orchestration/hosts/host-registry-contract'

/** Whether the worker runs on a login this coordinator handed out (its own, or a grant). */
function usesCoordinatorLogin(
  runtime: ResumeHost,
  source: MoveSource,
  dispatchId: string
): boolean {
  if (source.environmentId === null || source.conversationId === null) {
    return true
  }
  try {
    const row = runtime.parts.orchestration
      .getOrchestrationDb()
      .db.prepare(
        `SELECT 1 FROM worker_account_handouts
          WHERE conversation_id = ? AND (dispatch_id = ? OR dispatch_id IS NULL) LIMIT 1`
      )
      .get(source.conversationId, dispatchId)
    return row !== undefined
  } catch {
    // No handout was ever recorded on this coordinator: the table is made on the first one.
    return false
  }
}

async function roomWarning(
  runtime: ResumeHost,
  source: MoveSource,
  dispatchId: string,
  targetKey: string
): Promise<string | null> {
  // Without placement's chooser only paired servers are listed and nothing is foreseen.
  if (!runtime.parts?.orchestration?.pickWorkerTarget) {
    return null
  }
  const candidates = await resumeCandidates(runtime, {
    kind: 'dispatch_lost',
    dispatchId,
    taskId: source.taskId,
    environmentId: source.environmentId ?? COORDINATOR_HOST_ID
  }).catch(() => null)
  if (candidates === null || candidates.includes(targetKey)) {
    return null
  }
  const why = takeResumeRefusal(dispatchId)
  return why ? `placement finds no room there now (${why})` : 'placement finds no room there now'
}

/**
 * What would make the queued move fail when the turn ends, found now so the person hears it at
 * once: the target not live or draining, a login it may not be given, no room for the worker.
 * Null when nothing is foreseen; the move still runs at the turn's end either way.
 */
export async function foreseeQueuedMoveFailure(
  runtime: ResumeHost,
  source: MoveSource,
  dispatchId: string,
  target: OrchestrationWorkerServer | null
): Promise<string | null> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const targetKey = target?.environmentId ?? MOVE_TO_HERE
  const warnings: string[] = []
  if (target) {
    const state = readServerLease(db, target.environmentId)?.state ?? null
    if (state !== null && state !== 'live') {
      warnings.push(`the target is ${state}`)
    }
    if (drainingHostIds(db).has(target.environmentId)) {
      warnings.push('the target is draining')
    }
    if (
      !hostMayUseCoordinatorAccounts(target.environmentId, target.peerFingerprint) &&
      usesCoordinatorLogin(runtime, source, dispatchId)
    ) {
      warnings.push(
        "the target's trust is none, so it is not given this coordinator's login the worker uses"
      )
    }
  }
  const room = await roomWarning(runtime, source, dispatchId, targetKey)
  if (room) {
    warnings.push(room)
  }
  return warnings.length > 0 ? warnings.join('; ') : null
}
