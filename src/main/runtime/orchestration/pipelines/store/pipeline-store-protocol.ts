// Electron-free: shared by the pipeline store worker and its client.
export type PipelineRunStatus = 'running' | 'completed' | 'failed' | 'cancelling' | 'cancelled'
export type PipelineStageStatus =
  | 'pending'
  | 'starting'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type PipelineRunRow = {
  run_id: string
  pipeline_id: string
  source: 'repo' | 'user'
  def_hash: string
  def_snapshot: string
  trigger: string
  status: PipelineRunStatus
  spend_usd: number | null
  repo_id: string
  worktree_id: string
  created_at: string
  updated_at: string
}

export type PipelineRunSummary = Omit<PipelineRunRow, 'def_snapshot'>

/** A stage's Task is created when the stage starts, under the id chosen here. */
export type PipelineStageRow = {
  pipeline_run_id: string
  stage_id: string
  attempt: number
  task_id: string
  kind: 'agent' | 'command'
  status: PipelineStageStatus
  started_at: string | null
  ended_at: string | null
  result: string | null
}

export type NewPipelineRun = Pick<
  PipelineRunRow,
  'run_id' | 'pipeline_id' | 'source' | 'def_hash' | 'def_snapshot' | 'repo_id' | 'worktree_id'
> & {
  stages: { stageId: string; taskId: string; kind: 'agent' | 'command'; skipped: boolean }[]
}

export type PipelineStageKey = Pick<PipelineStageRow, 'pipeline_run_id' | 'stage_id' | 'attempt'>

export type PipelineStoreOps = {
  createRun: { args: [run: NewPipelineRun]; value: PipelineRunRow }
  getRun: { args: [runId: string]; value: PipelineRunRow | null }
  listRuns: { args: [repoId: string | null]; value: PipelineRunSummary[] }
  stages: { args: [runId: string]; value: PipelineStageRow[] }
  setStage: {
    args: [stage: PipelineStageKey, status: PipelineStageStatus, result: string | null]
    value: null
  }
  setStatus: { args: [runId: string, status: PipelineRunStatus]; value: null }
  activeRunIds: { args: []; value: string[] }
}

export type PipelineStoreOp = keyof PipelineStoreOps

export type PipelineStoreRequest = {
  [K in PipelineStoreOp]: { id: number; path: string; op: K; args: PipelineStoreOps[K]['args'] }
}[PipelineStoreOp]

export type PipelineStoreResponse =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: string }
