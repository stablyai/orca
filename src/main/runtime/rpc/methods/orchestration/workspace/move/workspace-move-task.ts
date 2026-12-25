import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { WorkspaceMoveParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-workspace-move-params'
import { NO_ANSWER_CODES } from '../../../../../orchestration/federation/remote-owned/remote-owed-actions'
import { chatMoveRunId } from '../../chat/move/chat-move-run'

/** Every workspace move is a Task of this one Run, so it shows where worker and chat moves show. */
const WORKSPACE_MOVE_RUN_OBJECTIVE = 'Workspace moves'

type MoveParams = z.infer<typeof WorkspaceMoveParams>

/** The target may have rebuilt the workspace: it gave no answer, or an unreadable one. */
export function restoreOutcomeUnknown(error: unknown): boolean {
  const data = error instanceof Error && 'data' in error ? error.data : undefined
  if (
    data &&
    typeof data === 'object' &&
    'effectsApplied' in data &&
    data.effectsApplied === false
  ) {
    return false
  }
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return typeof code !== 'string' || code === 'operation_unknown' || NO_ANSWER_CODES.has(code)
}

export async function carrierTask(
  runtime: OrcaRuntimeService,
  params: MoveParams,
  targetName: string
): Promise<string> {
  const db = runtime.getOrchestrationDb()
  const runId = await chatMoveRunId(
    (id) => db.runs.getRun(id) !== undefined,
    () =>
      db.runs.createRun({
        objective: WORKSPACE_MOVE_RUN_OBJECTIVE,
        coordinatorHandle: null,
        coordinatorPaneKey: null
      }).id,
    'workspace-move-run.json'
  )
  const verb = params.dryRun ? 'Check moving' : 'Move'
  return db.tasks.createTask({
    runId,
    spec: `${verb} a workspace to ${targetName}.`,
    taskTitle: `${verb} workspace to ${targetName}`
  }).id
}
