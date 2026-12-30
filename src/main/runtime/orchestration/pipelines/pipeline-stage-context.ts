import type { OrchestrationDb } from '../db/orchestration-db'
import { findAttempt, latestStages, stageOrigin } from './pipeline-attempts'
import { describeStageFailure } from './pipeline-gate'
import type { PipelineDefinition } from '#shared/pipelines/pipeline-schema'
import type { PipelineRunRow, PipelineStageRow } from './store/pipeline-store-protocol'

/** The workspace the nearest upstream agent ran in, else the Run's own. Every attempt of a stage
 *  runs in one workspace, so any attempt that started a worker names it. */
export function pipelineStageWorktree(
  db: OrchestrationDb,
  run: PipelineRunRow,
  definition: PipelineDefinition,
  needs: string[],
  stages: PipelineStageRow[]
): string {
  for (const dependency of needs) {
    const attempts = stages.filter((candidate) => candidate.stage_id === dependency).toReversed()
    for (const stage of attempts) {
      const dispatch = db.dispatches.getDispatchContext(stage.task_id)
      const worktreeId = dispatch && db.workerDispatches.getWorkerDispatch(dispatch.id)?.worktree_id
      if (worktreeId) {
        return worktreeId
      }
    }
    const parent = definition.stages.find((candidate) => candidate.id === dependency)
    if (parent) {
      return pipelineStageWorktree(db, run, definition, parent.needs, stages)
    }
  }
  return run.worktree_id
}

function workerWorktree(db: OrchestrationDb, stage: PipelineStageRow): string | undefined {
  const dispatch = db.dispatches.getDispatchContext(stage.task_id)
  return (dispatch && db.workerDispatches.getWorkerDispatch(dispatch.id)?.worktree_id) || undefined
}

/** The checkout a fix attempt repairs, or the one an earlier attempt of the stage ran in. */
export function earlierAttemptWorktree(
  db: OrchestrationDb,
  run: PipelineRunRow,
  definition: PipelineDefinition,
  stage: PipelineStageRow,
  rows: PipelineStageRow[]
): string | undefined {
  const fixing = findAttempt(rows, stageOrigin(stage).fixing)
  const target =
    fixing ?? rows.findLast((row) => row.stage_id === stage.stage_id && row.attempt < stage.attempt)
  const worker = target && workerWorktree(db, target)
  if (worker || !fixing) {
    return worker
  }
  const failed = definition.stages.find((candidate) => candidate.id === fixing.stage_id)
  return pipelineStageWorktree(db, run, definition, failed?.needs ?? [], rows)
}

/** A stage attempt's Task spec and title; a fix attempt adds the failure it fixes. */
export function pipelineStageTaskSpec(
  db: OrchestrationDb,
  definition: PipelineDefinition,
  stage: PipelineStageRow,
  rows: PipelineStageRow[]
): { spec: string; title: string; agent: boolean } {
  const spec = definition.stages.find((candidate) => candidate.id === stage.stage_id)!
  const title = spec.name ?? spec.id
  let text =
    spec.type === 'gate'
      ? `Gate ${spec.id}: ${spec.auto.join('; ') || 'no automatic checks'}`
      : renderPipelineStageSpec(db, spec, latestStages(rows), definition.inputs)
  const fixing = findAttempt(rows, stageOrigin(stage).fixing)
  if (!fixing) {
    return { spec: text, title, agent: spec.type === 'agent' }
  }
  const failure = describeStageFailure(fixing, db.tasks.getTask(fixing.task_id)?.result ?? null)
  text += `\n\n---\nThe ${fixing.stage_id} stage failed on attempt ${fixing.attempt}. Find and fix the cause in this workspace; that stage runs again after you finish.\n\n${failure}`
  return { spec: text, title: `${title} (fix ${fixing.stage_id})`, agent: true }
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
