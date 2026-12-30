import type { PipelineDefinition } from '#shared/pipelines/pipeline-schema'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import { latestStages } from './pipeline-attempts'
import {
  evaluateGate,
  gateNeedsPerson,
  pipelineGateRequest,
  recordedGateResult
} from './pipeline-gate'
import { requestPipelineGate } from './runtime-pipelines'
import type { PipelineRuns } from './store/pipeline-store-client'
import type { PipelineRunRow, PipelineStageRow } from './store/pipeline-store-protocol'

type GateStage = Extract<PipelineDefinition['stages'][number], { type: 'gate' }>

/** Gate stages of a PipelineDriver's Runs: automatic checks, and a person's decision. */
export class PipelineGateKeeper {
  constructor(
    private readonly runtime: OrcaRuntimeService,
    private readonly db: OrchestrationDb,
    private readonly runs: PipelineRuns,
    private readonly definitionOf: (run: PipelineRunRow) => PipelineDefinition,
    private readonly wake: (runId: string) => Promise<void>
  ) {}

  /** Decides a gate from its checks, or waits for a person. */
  async evaluate(
    run: PipelineRunRow,
    stage: PipelineStageRow,
    spec: GateStage,
    rows: PipelineStageRow[]
  ): Promise<void> {
    const checks = evaluateGate(spec, latestStages(rows))
    const passed = checks.every((check) => check.passed)
    const result = JSON.stringify({ checks })
    if (gateNeedsPerson(spec, passed)) {
      await this.runs.setStage(stage, 'waiting', result)
      const request = pipelineGateRequest(run.run_id, this.definitionOf(run), stage, checks)
      requestPipelineGate(this.runtime, request)
      return
    }
    const status = passed ? 'completed' : 'failed'
    this.db.taskStatus.updateTaskStatus(stage.task_id, status, result)
    await this.runs.setStage(stage, status, result)
  }

  /** Asks the desktop again about the Run's waiting gates; returns their stage ids. */
  async remind(runId: string): Promise<string[]> {
    const run = await this.runs.requireRun(runId)
    const waiting = latestStages(await this.runs.stages(runId)).filter(
      (stage) => stage.status === 'waiting'
    )
    for (const stage of waiting) {
      requestPipelineGate(this.runtime, pipelineGateRequest(runId, this.definitionOf(run), stage))
    }
    return waiting.map((stage) => stage.stage_id)
  }

  /** A person's answer to a waiting gate; the first answer wins. */
  async decide(
    runId: string,
    stageId: string,
    approved: boolean,
    note: string | undefined
  ): Promise<void> {
    const stage = latestStages(await this.runs.stages(runId)).find(
      (row) => row.stage_id === stageId
    )
    const result = JSON.stringify({
      ...(stage ? recordedGateResult(stage) : {}),
      decision: approved ? 'approved' : 'rejected',
      ...(note ? { note } : {})
    })
    const status = approved ? 'completed' : 'failed'
    if (
      stage?.status !== 'waiting' ||
      !(await this.runs.claimStage(stage, 'waiting', status, result))
    ) {
      throw new Error(`Stage ${stageId} is not waiting for a decision`)
    }
    this.db.taskStatus.updateTaskStatus(stage.task_id, status, result)
    await this.wake(runId)
  }
}
