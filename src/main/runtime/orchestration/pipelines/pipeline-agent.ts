import { createHash } from 'node:crypto'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { TaskRow } from '../db/orchestration-records'
import type { PipelineDefinition } from '#shared/pipelines/pipeline-schema'
import { startLocalWorker } from '../../rpc/methods/orchestration/worker/start/local-worker-start'
import {
  decideWorkerStartMode,
  readWorkerStartModeSettings
} from '../../rpc/methods/orchestration/structured-workers/orchestration-worker-start-mode'
import type { PipelineRunRow, PipelineStageRow } from './store/pipeline-store-protocol'

export async function startPipelineAgent(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  run: PipelineRunRow
  stage: PipelineStageRow
  task: TaskRow
  spec: Extract<PipelineDefinition['stages'][number], { type: 'agent' }>
  worktreeId: string
}): Promise<void> {
  const { runtime, db, run, stage, task, spec } = args
  const coordinator = db.runs.getRun(run.run_id)!
  const params = {
    from: coordinator.coordinator_handle ?? `pipeline:${run.run_id}`,
    task: task.id,
    agent: spec.agent,
    model: spec.model,
    effort: spec.effort,
    skill: spec.skill,
    account: spec.account,
    pipelinePermission: spec.permission,
    worktree: spec.worktree === 'current' ? `id:${args.worktreeId}` : spec.worktree,
    ...(spec.worktree !== 'current' ? { repo: `id:${run.repo_id}`, setup: 'skip' as const } : {})
  }
  const mutation = {
    callerFingerprint: `pipeline:${run.run_id}`,
    requestId: `${stage.stage_id}:${stage.attempt}`,
    method: 'orchestration.workerStart',
    payloadHash: createHash('sha256').update(JSON.stringify(params)).digest('hex')
  }
  if (db.mutationReceipts.getMutationReceipt(mutation.callerFingerprint, mutation.requestId)) {
    throw new Error('Worker acceptance exists without a dispatch; refusing to dispatch twice')
  }
  await startLocalWorker({
    params,
    runtime,
    db,
    bindRun: () => coordinator,
    taskDeps: undefined,
    coordinator: null,
    existingTask: task,
    orchestrationMutation: mutation,
    mode: decideWorkerStartMode({
      params,
      settings: readWorkerStartModeSettings(runtime.parts.host)
    }),
    parentPermission: { agent: spec.agent, mode: spec.permission },
    systemCreator: { kind: 'system', starter: 'owner' },
    systemCoordinatorWorktreeId: run.worktree_id
  })
}
