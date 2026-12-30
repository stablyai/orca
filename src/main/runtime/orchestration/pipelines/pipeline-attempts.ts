import type { PipelineDefinition } from '#shared/pipelines/pipeline-schema'
import { MAX_ORCA_YAML_COLLECTION_ENTRIES } from '#shared/workspace-setup/orca-yaml-file-limit'
import type {
  NewPipelineAttempt,
  PipelineStageKind,
  PipelineStageOrigin,
  PipelineStageRow
} from './store/pipeline-store-protocol'

type PipelineStage = PipelineDefinition['stages'][number]

export function pipelineStageKind(stage: PipelineStage): PipelineStageKind {
  if (stage.type === 'action') {
    throw new Error(`Pipeline action ${stage.action} is not executable`)
  }
  return stage.type
}

/** Each stage's newest attempt, in the order the stages were first recorded. */
export function latestStages(rows: PipelineStageRow[]): PipelineStageRow[] {
  const latest = new Map<string, PipelineStageRow>()
  for (const row of rows) {
    const seen = latest.get(row.stage_id)
    if (!seen || row.attempt > seen.attempt) {
      latest.set(row.stage_id, row)
    }
  }
  return [...latest.values()]
}

export function stageOrigin(row: PipelineStageRow): PipelineStageOrigin {
  if (!row.origin) {
    return {}
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only addAttempts writes origin, from a PipelineStageOrigin.
    return JSON.parse(row.origin) as PipelineStageOrigin
  } catch {
    return {}
  }
}

export function findAttempt(
  rows: PipelineStageRow[],
  key: { stage: string; attempt: number } | undefined
): PipelineStageRow | undefined {
  return key && rows.find((row) => row.stage_id === key.stage && row.attempt === key.attempt)
}

/** Pending (or interrupted at start) and every need's newest attempt completed; a rerun also waits
 *  for the fix attempt it follows. */
export function isAttemptStartable(
  stage: PipelineStageRow,
  rows: PipelineStageRow[],
  definition: PipelineDefinition
): boolean {
  if (stage.status !== 'pending' && stage.status !== 'starting') {
    return false
  }
  const after = stageOrigin(stage).after
  if (after && findAttempt(rows, after)?.status !== 'completed') {
    return false
  }
  const latest = latestStages(rows)
  return (
    definition.stages.find((candidate) => candidate.id === stage.stage_id)?.needs ?? []
  ).every((need) => latest.find((candidate) => candidate.stage_id === need)?.status === 'completed')
}

export type FixRound = { attempts: NewPipelineAttempt[] } | { stop: string }

/** Stages that transitively need `id`. */
function descendants(definition: PipelineDefinition, id: string): string[] {
  const found = new Set<string>()
  const pending = [id]
  while (pending.length) {
    const current = pending.pop()!
    for (const stage of definition.stages) {
      if (stage.needs.includes(current) && !found.has(stage.id)) {
        found.add(stage.id)
        pending.push(stage.id)
      }
    }
  }
  return [...found]
}

/**
 * The attempts that answer `failed` with its stage's onFailure: one attempt of the fix agent, then
 * its reruns (the failed stage, the listed stages, and whatever already ran after them). Null when
 * the stage declares no recovery; a stop reason when recovery is exhausted or made no difference.
 */
export function planFixRound(
  definition: PipelineDefinition,
  rows: PipelineStageRow[],
  failed: PipelineStageRow,
  newTaskId: () => string
): FixRound | null {
  const recovery = definition.stages.find((stage) => stage.id === failed.stage_id)?.onFailure
  if (!recovery) {
    return null
  }
  const rounds = rows.filter((row) => stageOrigin(row).fixing?.stage === failed.stage_id).length
  if (rounds >= recovery.maxAttempts) {
    return { stop: `Stage ${failed.stage_id} still failed after ${rounds} fix attempt(s)` }
  }
  const previous = rows.findLast(
    (row) =>
      row.stage_id === failed.stage_id && row.status === 'failed' && row.attempt < failed.attempt
  )
  if (previous && failed.result !== null && previous.result === failed.result) {
    return { stop: `Stage ${failed.stage_id} failed the same way after a fix` }
  }
  const latest = latestStages(rows)
  const nextAttempt = (stageId: string): number =>
    Math.max(0, ...rows.filter((row) => row.stage_id === stageId).map((row) => row.attempt)) + 1
  const fix: NewPipelineAttempt = {
    stageId: recovery.fixWith,
    attempt: nextAttempt(recovery.fixWith),
    taskId: newTaskId(),
    kind: 'agent',
    origin: { fixing: { stage: failed.stage_id, attempt: failed.attempt } }
  }
  const rerun = new Set([...(recovery.rerun ?? []), failed.stage_id])
  for (const id of rerun) {
    for (const descendant of descendants(definition, id)) {
      if (latest.find((row) => row.stage_id === descendant)?.status !== 'pending') {
        rerun.add(descendant)
      }
    }
  }
  rerun.delete(recovery.fixWith)
  const reruns = definition.stages
    .filter((stage) => rerun.has(stage.id))
    .map((stage): NewPipelineAttempt => ({
      stageId: stage.id,
      attempt: nextAttempt(stage.id),
      taskId: newTaskId(),
      kind: pipelineStageKind(stage),
      origin: { after: { stage: fix.stageId, attempt: fix.attempt } }
    }))
  if (rows.length + 1 + reruns.length > MAX_ORCA_YAML_COLLECTION_ENTRIES * 4) {
    return { stop: 'The Run reached its limit of stage attempts' }
  }
  return { attempts: [fix, ...reruns] }
}
