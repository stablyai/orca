import { errorMessage } from '#shared/errors/error-message'
import { CANCELLED_TASK_RESULT } from '#shared/orchestration/orchestration-task-cancellation'
import { pipelineSchema, type PipelineDefinition } from '#shared/pipelines/pipeline-schema'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { TaskRow } from '../db/orchestration-records'
import { stopWorkerAndHelpers } from '../../rpc/methods/orchestration/worker/worker-stop'
import { assertWorkerStartTaskSpecWithinPromptBudget } from '../../rpc/methods/orchestration/worker/start/admission/worker-start-prompt-budget'
import { settleRestartCutStart } from '../workers/turn-stops/awaiting-worker-start-report'
import { generateId } from '../db/generated-id'
import { startPipelineAgent } from './pipeline-agent'
import { runPipelineCommand } from './pipeline-command'
import { isAttemptStartable, latestStages, planFixRound } from './pipeline-attempts'
import { PipelineGateKeeper } from './pipeline-gate-keeper'
import { PipelineRunDeadlines } from './pipeline-run-deadlines'
import {
  earlierAttemptWorktree,
  pipelineStageTaskSpec,
  pipelineStageWorktree
} from './pipeline-stage-context'
import { pipelineRuns, type PipelineRuns } from './store/pipeline-store-client'
import type {
  PipelineRunRow,
  PipelineStageRow,
  PipelineStageStatus
} from './store/pipeline-store-protocol'

const drivers = new WeakMap<OrchestrationDb, PipelineDriver>()
const ACTIVE = new Set<PipelineStageStatus>(['starting', 'running'])
const ENDED = new Set<PipelineStageStatus>(['completed', 'failed', 'cancelled'])
const WORKER_ENDED_UNFINISHED = 'The stage worker ended without completing its Task'
const TIME_LIMIT_REASON = 'The Run reached its time limit'

type PipelineStage = PipelineDefinition['stages'][number]

function definitionOf(run: PipelineRunRow): PipelineDefinition {
  return pipelineSchema.parse(JSON.parse(run.def_snapshot))
}

function specOf(definition: PipelineDefinition, stageId: string): PipelineStage {
  return definition.stages.find((candidate) => candidate.id === stageId)!
}

export function pipelineDriver(
  runtime: OrcaRuntimeService,
  db = runtime.parts.orchestration.getOrchestrationDb()
): PipelineDriver {
  let driver = drivers.get(db)
  if (!driver) {
    driver = new PipelineDriver(runtime, db, pipelineRuns(db))
    drivers.set(db, driver)
    void driver.restore()
  }
  return driver
}

function settledTask(task: TaskRow | undefined): task is TaskRow & {
  status: 'completed' | 'failed'
} {
  return task?.status === 'completed' || task?.status === 'failed'
}

export class PipelineDriver {
  private readonly queued = new Set<string>()
  private readonly busy = new Map<string, Promise<void>>()
  private readonly commands = new Map<string, AbortController>()
  private readonly deadlines = new PipelineRunDeadlines(
    (runId) => void this.stopAtTimeLimit(runId),
    (runId) => void this.wake(runId)
  )
  /** Runs whose cancelled command may have left processes behind; they stay cancelling. */
  private readonly unconfirmedCommandStops = new Set<string>()
  readonly gates: PipelineGateKeeper
  private closed = false
  private restoration: Promise<void> | undefined

  constructor(
    private readonly runtime: OrcaRuntimeService,
    private readonly db: OrchestrationDb,
    private readonly runs: PipelineRuns
  ) {
    this.gates = new PipelineGateKeeper(runtime, db, runs, definitionOf, (runId) =>
      this.wake(runId)
    )
    db.onClose(() => {
      this.closed = true
      for (const controller of this.commands.values()) {
        controller.abort()
      }
      this.deadlines.clearAll()
    })
  }

  restore(): Promise<void> {
    this.restoration ??= this.restoreRuns().catch((error) =>
      console.warn('[pipelines] Restart recovery failed', error)
    )
    return this.restoration
  }

  private setStage(
    stage: PipelineStageRow,
    status: PipelineStageStatus,
    result?: unknown
  ): Promise<null> {
    return this.runs.setStage(stage, status, result === undefined ? null : JSON.stringify(result))
  }

  private async restoreRuns(): Promise<void> {
    const runIds = await this.runs.activeRunIds()
    if (!runIds.length) {
      return
    }
    await this.runtime.parts.orchestration.startupWorkerAuthority.wait([], 120_000)
    for (const runId of runIds) {
      if (this.closed) {
        return
      }
      for (const stage of latestStages(await this.runs.stages(runId))) {
        if (ACTIVE.has(stage.status)) {
          await this.reconcileInterrupted(stage)
        }
      }
      await this.gates.remind(runId)
      void this.wake(runId)
    }
  }

  private async reconcileInterrupted(stage: PipelineStageRow): Promise<void> {
    if (stage.kind === 'gate') {
      // An interrupted gate evaluates again; it has no process of its own.
      return
    }
    if (stage.kind === 'agent') {
      const dispatch = this.db.dispatches.getDispatchContext(stage.task_id)
      if (dispatch) {
        settleRestartCutStart(this.db, dispatch.id, this.runtime, this.runtime.parts.mail)
      }
      return
    }
    const task = this.db.tasks.getTask(stage.task_id)
    if (settledTask(task)) {
      await this.setStage(stage, task.status, { result: task.result })
      return
    }
    if (task) {
      this.db.taskStatus.updateTaskStatus(stage.task_id, 'failed', 'interrupted')
    }
    await this.setStage(stage, 'failed', { reason: 'interrupted' })
  }

  wake(runId: string): Promise<void> {
    if (this.closed) {
      return Promise.resolve()
    }
    this.queued.add(runId)
    const busy = this.busy.get(runId)
    if (busy) {
      return busy
    }
    const work = Promise.resolve()
      .then(async () => {
        await this.restoration
        while (!this.closed && this.queued.delete(runId)) {
          await this.advance(runId)
        }
      })
      .catch((error) => this.failRun(runId, error))
      .finally(() => this.busy.delete(runId))
    this.busy.set(runId, work)
    return work
  }

  private async failRun(runId: string, error: unknown): Promise<void> {
    console.warn('[pipelines] Run reconciliation failed', runId, error)
    if (this.closed) {
      return
    }
    const message = errorMessage(error)
    try {
      if ((await this.runs.requireRun(runId)).status === 'cancelling') {
        // An unconfirmed stop leaves the Run cancelling, so cancel can be resumed.
        return
      }
      for (const stage of await this.runs.stages(runId)) {
        if (stage.status !== 'starting') {
          continue
        }
        if (!(await this.stopAcceptedWorker(stage))) {
          // A worker that may still run keeps its stage open for the next wake or restart to settle.
          return
        }
        if (this.db.tasks.getTask(stage.task_id)?.status === 'ready') {
          this.db.taskStatus.updateTaskStatus(stage.task_id, 'failed', message)
        }
        await this.setStage(stage, 'failed', { error: message })
      }
      await this.runs.setStatus(runId, 'failed')
    } catch (storeError) {
      console.warn('[pipelines] Could not record the failed Run', runId, storeError)
    }
  }

  /** Stops a worker the stage already started; true when none is left running. */
  private async stopAcceptedWorker(stage: PipelineStageRow): Promise<boolean> {
    const dispatch = this.db.dispatches.getDispatchContext(stage.task_id)
    if (
      !dispatch ||
      (dispatch.status !== 'pending' && dispatch.status !== 'dispatched') ||
      !this.db.workerDispatches.getWorkerDispatch(dispatch.id)
    ) {
      return true
    }
    try {
      const receipt = await stopWorkerAndHelpers(this.runtime, dispatch.id, undefined)
      return receipt.alreadySettled || receipt.state === 'stopped'
    } catch (error) {
      console.warn('[pipelines] Could not stop the stage worker', dispatch.id, error)
      return false
    }
  }

  async cancel(runId: string, reason: string | null = null): Promise<void> {
    const run = await this.runs.requireRun(runId)
    if (run.status === 'completed' || run.status === 'cancelled') {
      return
    }
    if (reason && run.status !== 'running') {
      return
    }
    await this.runs.setStatus(runId, 'cancelling', reason)
    this.commands.get(runId)?.abort()
    await this.busy.get(runId)
    await this.cancelActive(runId)
  }

  private async cancelActive(runId: string): Promise<void> {
    if (this.unconfirmedCommandStops.has(runId)) {
      throw new Error(
        'Command termination is unconfirmed; its processes may still run in the workspace'
      )
    }
    const stages = await this.runs.stages(runId)
    for (const stage of stages) {
      if (!(await this.stopAcceptedWorker(stage))) {
        throw new Error(`Worker stop is unconfirmed for stage ${stage.stage_id}`)
      }
    }
    for (const stage of stages) {
      if (ENDED.has(stage.status)) {
        continue
      }
      const task = this.db.tasks.getTask(stage.task_id)
      if (task?.status === 'completed') {
        await this.setStage(stage, 'completed', { result: task.result })
        continue
      }
      if (task && task.status !== 'failed') {
        this.db.taskStatus.updateTaskStatus(stage.task_id, 'failed', CANCELLED_TASK_RESULT)
      }
      await this.setStage(stage, 'cancelled', { reason: 'cancelled' })
    }
    const run = await this.runs.requireRun(runId)
    // A time limit stops the Run like a cancel, but the Run failed.
    await this.runs.setStatus(runId, run.reason === TIME_LIMIT_REASON ? 'failed' : 'cancelled')
  }

  private async advance(runId: string): Promise<void> {
    const run = await this.runs.requireRun(runId)
    if (run.status === 'cancelling') {
      return this.cancelActive(runId)
    }
    if (run.status !== 'running') {
      this.deadlines.clear(runId)
      return
    }
    if (!this.db.runs.getRunRaw(runId)) {
      throw new Error(`Orchestration Run ${runId} no longer exists`)
    }
    const definition = definitionOf(run)
    if (this.deadlines.passed(run, definition)) {
      void this.stopAtTimeLimit(runId)
      return
    }
    for (const stage of latestStages(await this.runs.stages(runId))) {
      const task = this.db.tasks.getTask(stage.task_id)
      if (ACTIVE.has(stage.status) && settledTask(task)) {
        await this.setStage(stage, task.status, { result: task.result })
      } else if (stage.status === 'running' && this.workerEndedUnfinished(stage)) {
        // The accepted Dispatch is kept; the stage fails rather than dispatching again.
        this.db.taskStatus.updateTaskStatus(stage.task_id, 'failed', WORKER_ENDED_UNFINISHED)
        await this.setStage(stage, 'failed', { reason: WORKER_ENDED_UNFINISHED })
      }
    }
    this.drainRunMail(runId)
    const rows = await this.runs.stages(runId)
    const stages = latestStages(rows)
    const failed = stages.find((stage) => stage.status === 'failed')
    if (failed) {
      return this.recover(runId, definition, rows, failed)
    }
    if (stages.every((stage) => stage.status === 'completed')) {
      this.deadlines.clear(runId)
      await this.runs.setStatus(runId, 'completed')
      return
    }
    const next = stages.find((stage) => isAttemptStartable(stage, rows, definition))
    if (next) {
      await this.startStage(run, definition, next, rows)
      if (!this.closed) {
        this.queued.add(runId)
      }
    }
  }

  /** Starts the failed stage's fix round, or fails the Run when it has none left. */
  private async recover(
    runId: string,
    definition: PipelineDefinition,
    rows: PipelineStageRow[],
    failed: PipelineStageRow
  ): Promise<void> {
    const round = planFixRound(definition, rows, failed, () => generateId('task'))
    if (round && 'attempts' in round) {
      await this.runs.addAttempts(runId, round.attempts)
      this.queued.add(runId)
      return
    }
    this.deadlines.clear(runId)
    await this.runs.setStatus(runId, 'failed', round?.stop ?? null)
  }

  private stopAtTimeLimit(runId: string): Promise<void> {
    return this.cancel(runId, TIME_LIMIT_REASON).catch((error) =>
      console.warn('[pipelines] Could not stop a Run at its time limit', runId, error)
    )
  }

  /** The stage's worker Dispatch ended while its Task is still open, so nothing will finish it. */
  private workerEndedUnfinished(stage: PipelineStageRow): boolean {
    const dispatch = this.db.dispatches.getDispatchContext(stage.task_id)
    return Boolean(
      dispatch &&
      dispatch.status !== 'pending' &&
      dispatch.status !== 'dispatched' &&
      this.db.workerDispatches.getWorkerDispatch(dispatch.id)
    )
  }

  /** Workers' completion mail wakes the driver; its contents are already on their Tasks. */
  private drainRunMail(runId: string): void {
    const mail = this.db.runDeliveries.getUnreadRunMailbox(runId, 100, ['worker_done'])
    if (mail.length) {
      this.db.inbox.markAsRead(
        mail.map((message) => message.id),
        { kind: 'orca' }
      )
      if (mail.length === 100) {
        this.queued.add(runId)
      }
    }
  }

  private async startStage(
    run: PipelineRunRow,
    definition: PipelineDefinition,
    stage: PipelineStageRow,
    rows: PipelineStageRow[]
  ): Promise<void> {
    if (this.db.dispatches.getDispatchContext(stage.task_id)) {
      await this.setStage(stage, 'running')
      return
    }
    const spec = specOf(definition, stage.stage_id)
    const task = await this.stageTask(run, definition, stage, rows)
    if (task.status !== 'ready') {
      return
    }
    await this.setStage(stage, 'starting')
    if (spec.type === 'gate') {
      return this.gates.evaluate(run, stage, spec, rows)
    }
    const earlier = earlierAttemptWorktree(this.db, run, definition, stage, rows)
    const worktreeId = earlier ?? pipelineStageWorktree(this.db, run, definition, spec.needs, rows)
    if (spec.type === 'agent') {
      await startPipelineAgent({
        runtime: this.runtime,
        db: this.db,
        run,
        stage,
        task,
        // A fix or rerun works on the checkout its failure left, never a new one.
        spec: earlier ? { ...spec, worktree: 'current' } : spec,
        worktreeId
      })
      if (!this.closed) {
        await this.setStage(stage, 'running')
      }
    } else if (spec.type === 'command') {
      await this.runCommand(run.run_id, stage, spec, worktreeId)
    }
  }

  /** The stage's Task, created now under its reserved id so a restart finds it again. */
  private async stageTask(
    run: PipelineRunRow,
    definition: PipelineDefinition,
    stage: PipelineStageRow,
    rows: PipelineStageRow[]
  ): Promise<TaskRow> {
    const existing = this.db.tasks.getTask(stage.task_id)
    if (existing) {
      return existing
    }
    const { spec, title, agent } = pipelineStageTaskSpec(this.db, definition, stage, rows)
    if (agent) {
      await assertWorkerStartTaskSpecWithinPromptBudget(spec)
    }
    return this.db.tasks.createTask({
      id: stage.task_id,
      runId: run.run_id,
      spec,
      taskTitle: title
    })
  }

  private async runCommand(
    runId: string,
    stage: PipelineStageRow,
    spec: Extract<PipelineDefinition['stages'][number], { type: 'command' }>,
    worktreeId: string
  ): Promise<void> {
    const controller = new AbortController()
    this.commands.set(runId, controller)
    // A cancel that landed before the controller existed could not abort it; never start the command.
    if ((await this.runs.requireRun(runId)).status === 'cancelling') {
      this.commands.delete(runId)
      return
    }
    this.db.dispatches.createDispatchContext({
      taskId: stage.task_id,
      assigneeHandle: `pipeline-command:${runId}:${stage.stage_id}`,
      creator: { kind: 'system', starter: 'owner' },
      maxDepth: 1
    })
    await this.setStage(stage, 'running')
    let terminated = false
    let exited = false
    try {
      const outcome = await runPipelineCommand(
        this.runtime,
        worktreeId,
        spec,
        controller.signal,
        () => {
          terminated = true
        }
      )
      exited = true
      if (this.closed || (await this.runs.requireRun(runId)).status === 'cancelling') {
        return
      }
      const status = outcome.code === 0 && !outcome.timedOut ? 'completed' : 'failed'
      this.db.taskStatus.updateTaskStatus(stage.task_id, status, JSON.stringify(outcome))
      await this.setStage(stage, status, outcome)
    } catch (error) {
      if (this.closed || (await this.runs.requireRun(runId)).status === 'cancelling') {
        return
      }
      const message = errorMessage(error)
      this.db.taskStatus.updateTaskStatus(stage.task_id, 'failed', message)
      await this.setStage(stage, 'failed', { error: message })
    } finally {
      this.commands.delete(runId)
      // A rejected start spawned nothing; only a resolved run can leave a tree behind.
      if (controller.signal.aborted && exited && !terminated) {
        this.unconfirmedCommandStops.add(runId)
      }
    }
  }
}
