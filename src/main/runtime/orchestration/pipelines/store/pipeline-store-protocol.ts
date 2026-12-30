// Electron-free: shared by the pipeline store worker and its client.
export type PipelineRunStatus = 'running' | 'completed' | 'failed' | 'cancelling' | 'cancelled'
export type PipelineStageStatus =
  | 'pending'
  | 'starting'
  | 'running'
  | 'waiting'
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
  /** Why the Run ended as it did, when the stage results alone do not say. */
  reason: string | null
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
  kind: PipelineStageKind
  status: PipelineStageStatus
  started_at: string | null
  ended_at: string | null
  result: string | null
  /** JSON PipelineStageOrigin for an attempt a fix round added; null for the first. */
  origin: string | null
}

export type PipelineStageKind = 'agent' | 'command' | 'gate'

export type PipelineStageAttemptKey = { stage: string; attempt: number }
/** A fix attempt names the failure it fixes; a rerun waits for the fix attempt it follows. */
export type PipelineStageOrigin = {
  fixing?: PipelineStageAttemptKey
  after?: PipelineStageAttemptKey
}

export type NewPipelineRun = Pick<
  PipelineRunRow,
  'run_id' | 'pipeline_id' | 'source' | 'def_hash' | 'def_snapshot' | 'repo_id' | 'worktree_id'
> & {
  stages: { stageId: string; taskId: string; kind: PipelineStageKind; skipped: boolean }[]
}

export type NewPipelineAttempt = {
  stageId: string
  attempt: number
  taskId: string
  kind: PipelineStageKind
  origin: PipelineStageOrigin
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
  /** Moves a stage only from `from`; false when it already moved on. */
  claimStage: {
    args: [
      stage: PipelineStageKey,
      from: PipelineStageStatus,
      status: PipelineStageStatus,
      result: string | null
    ]
    value: boolean
  }
  addAttempts: { args: [runId: string, attempts: NewPipelineAttempt[]]; value: null }
  setStatus: {
    args: [runId: string, status: PipelineRunStatus, reason?: string | null]
    value: null
  }
  activeRunIds: { args: []; value: string[] }
}

export type PipelineStoreOp = keyof PipelineStoreOps

export type PipelineStoreRequest = {
  [K in PipelineStoreOp]: { id: number; path: string; op: K; args: PipelineStoreOps[K]['args'] }
}[PipelineStoreOp]

export type PipelineStoreResponse =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: string }
