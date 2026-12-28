import type { OrchestrationDb } from '../db/orchestration-db'
import type { PipelineDefinition } from '#shared/pipelines/pipeline-schema'
import type { PipelineRunRow, PipelineStageRow } from './store/pipeline-store-protocol'

/** The workspace the nearest upstream agent ran in, else the Run's own. */
export function pipelineStageWorktree(
  db: OrchestrationDb,
  run: PipelineRunRow,
  definition: PipelineDefinition,
  needs: string[],
  stages: PipelineStageRow[]
): string {
  for (const dependency of needs) {
    const stage = stages.find((candidate) => candidate.stage_id === dependency)
    if (!stage) {
      continue
    }
    const dispatch = db.dispatches.getDispatchContext(stage.task_id)
    const worktreeId = dispatch && db.workerDispatches.getWorkerDispatch(dispatch.id)?.worktree_id
    if (worktreeId) {
      return worktreeId
    }
    const parent = definition.stages.find((candidate) => candidate.id === dependency)
    if (parent) {
      return pipelineStageWorktree(db, run, definition, parent.needs, stages)
    }
  }
  return run.worktree_id
}

/** The stage's spec with its inputs and upstream results filled in. */
export function renderPipelineStageSpec(
  db: OrchestrationDb,
  spec: PipelineDefinition['stages'][number],
  stages: PipelineStageRow[],
  inputs: PipelineDefinition['inputs']
): string {
  if (spec.type !== 'agent') {
    return spec.type === 'command' ? spec.run : ''
  }
  return spec.prompt.replace(
    /\{\{\s*(?:inputs\.([a-zA-Z][a-zA-Z0-9_-]*)|stages\.([a-zA-Z][a-zA-Z0-9_-]*)\.result)\s*\}\}/g,
    (_match, inputId: string | undefined, id: string | undefined) => {
      if (inputId) {
        return String(inputs?.[inputId]?.default ?? '')
      }
      const dependency = stages.find((candidate) => candidate.stage_id === id)
      return dependency ? (db.tasks.getTask(dependency.task_id)?.result ?? '') : ''
    }
  )
}
