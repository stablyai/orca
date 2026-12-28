import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { resolveOrcaSessionParty } from '../../../../../orchestration/addressing/orchestration-party'
import { readActingSessionRecord } from '../../../../orchestration/callers/orchestration-session-caller'
import type { WorkerMoveCaller } from './worker-move'
import { isPersonCaller } from '../../access/worker-approval-access'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { describeSource } from './worker-move-plan'
import { moveCallerForTask } from './resume-candidates'

const DOCK_MOVE_CALLER = 'orca:worker-dock'

/** The context a move starts its retry with. When `from` is a chat coordinating the Run, the start
 *  acts as that session, resolved here from the Run's own record: a chat is never a declarable caller. */
export async function moveCallerContext<C extends WorkerMoveCaller>(
  ctx: C,
  from: string
): Promise<C> {
  const orcaSessionId = ctx.orchestrationCaller ? null : parseOrcaSessionAddress(from)
  if (!orcaSessionId) {
    return ctx
  }
  const party = resolveOrcaSessionParty(
    orcaSessionId,
    ctx.runtime.parts.orchestration.getOrchestrationDb()
  )
  // A worker's session address resolves to its handle, which the declared path accepts.
  if (party.terminalHandle !== null) {
    return ctx
  }
  const { sessionId, record } = await readActingSessionRecord(
    ctx.runtime,
    orcaSessionId,
    'orchestration.workerStart'
  )
  return {
    ...ctx,
    orchestrationCaller: Object.freeze({
      ...party,
      sessionId,
      workspaceId: record.location.workspaceId
    })
  }
}

/** A move that names no caller is a person's, from the chat's worker dock: it moves as the Run's
 *  coordinator, since a chat is never a declarable caller. */
export function ownerMoveCaller(ctx: WorkerMoveCaller, dispatchId: string): string {
  if (!isPersonCaller(ctx)) {
    throw new OrchestrationError(
      'invalid_argument',
      'Missing --from: name the coordinator moving this worker. No effects were applied.',
      { effectsApplied: false }
    )
  }
  const { taskId } = describeSource(ctx.runtime, dispatchId)
  return moveCallerForTask(ctx.runtime, taskId, DOCK_MOVE_CALLER)
}
