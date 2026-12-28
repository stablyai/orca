import type { OrchestrationDb } from '../db/orchestration-db'
import { totalTaskCount } from '../db/tasks/task-status-queries'
import type { MessageRow, CoordinatorStatus } from '../db/orchestration-records'
import { reconcileLifecycleMessage } from '../workers/lifecycle/lifecycle-reconciliation'
import type { CoordinatorRuntime, WorktreeDrift } from './coordinator-runtime-contract'
import { applyEscalationToDispatch } from './escalation/coordinator-escalation-triage'
import { evaluateDagConvergence } from './coordinator-dag-convergence'
import {
  openDecisionGateFromMessage,
  reblockTasksWithPendingGates
} from './decision-gates/coordinator-decision-gates'
import {
  dispatchTaskToWorker,
  listAvailableWorkerTerminals
} from './dispatch/coordinator-task-dispatch'
import { NESTED_WORKER_MAX_DEPTH_DEFAULT } from '../../../../shared/orchestration/workers/nested-worker-depth'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'

export type CoordinatorOptions = {
  spec: string
  coordinatorHandle: string
  pollIntervalMs?: number
  maxConcurrent?: number
  worktree?: string
  onLog?: (msg: string) => void
}

type CoordinatorState = {
  runId: string
  phase: 'decomposing' | 'dispatching' | 'monitoring' | 'merging' | 'done'
  completedTasks: string[]
  failedTasks: string[]
  escalations: MessageRow[]
}

const DEFAULT_POLL_MS = 2000
const MAX_CONCURRENT_DEFAULT = 4

export class Coordinator {
  private db: OrchestrationDb
  private runtime: CoordinatorRuntime
  private state: CoordinatorState
  private stopped = false
  private opts: Required<Omit<CoordinatorOptions, 'onLog' | 'worktree'>> & {
    onLog: (msg: string) => void
    worktree?: string
  }

  constructor(db: OrchestrationDb, runtime: CoordinatorRuntime, options: CoordinatorOptions) {
    this.db = db
    this.runtime = runtime
    this.opts = {
      spec: options.spec,
      coordinatorHandle: options.coordinatorHandle,
      pollIntervalMs: options.pollIntervalMs ?? DEFAULT_POLL_MS,
      maxConcurrent: options.maxConcurrent ?? MAX_CONCURRENT_DEFAULT,
      worktree: options.worktree,
      onLog: options.onLog ?? (() => {})
    }
    this.state = {
      runId: '',
      phase: 'decomposing',
      completedTasks: [],
      failedTasks: [],
      escalations: []
    }
  }

  async run(): Promise<{
    runId: string
    status: CoordinatorStatus
    completedTasks: string[]
    failedTasks: string[]
    escalations: MessageRow[]
  }> {
    const run = this.db.coordinatorRuns.createCoordinatorRun({
      spec: this.opts.spec,
      coordinatorHandle: this.opts.coordinatorHandle,
      pollIntervalMs: this.opts.pollIntervalMs
    })
    return this.executeLoop(run.id)
  }

  // RPC already created the run to return its id immediately.
  async runFromExistingRun(runId: string): Promise<{
    runId: string
    status: CoordinatorStatus
    completedTasks: string[]
    failedTasks: string[]
    escalations: MessageRow[]
  }> {
    return this.executeLoop(runId)
  }

  private async executeLoop(runId: string): Promise<{
    runId: string
    status: CoordinatorStatus
    completedTasks: string[]
    failedTasks: string[]
    escalations: MessageRow[]
  }> {
    this.state.runId = runId
    this.opts.onLog(`Coordinator run ${runId} started`)

    try {
      await this.decompose()

      while (!this.stopped) {
        const converged = await this.tick()
        if (converged) {
          break
        }
        await this.sleep(this.opts.pollIntervalMs)
      }

      // Stopping with incomplete tasks makes the run fail.
      const counts = this.db.tasks.countTasksByStatus()
      const allDone =
        counts.pending === 0 &&
        counts.ready === 0 &&
        counts.dispatched === 0 &&
        counts.blocked === 0
      const failedTasks = [
        ...new Set([
          ...this.state.failedTasks,
          ...(counts.failed > 0 ? this.db.tasks.listTaskIdsByStatus('failed') : [])
        ])
      ]
      const finalStatus =
        this.stopped || failedTasks.length > 0 || !allDone ? 'failed' : 'completed'
      this.db.coordinatorRuns.updateCoordinatorRun(runId, finalStatus)
      this.opts.onLog(`Coordinator run ${runId} ${finalStatus}`)

      return {
        runId,
        status: finalStatus,
        completedTasks: this.state.completedTasks,
        failedTasks,
        escalations: this.state.escalations
      }
    } catch (err) {
      this.db.coordinatorRuns.updateCoordinatorRun(runId, 'failed')
      throw err
    }
  }

  stop(): void {
    this.stopped = true
  }

  // Tasks must be pre-created until decomposition is implemented.
  private async decompose(): Promise<void> {
    this.state.phase = 'decomposing'
    const total = totalTaskCount(this.db.tasks.countTasksByStatus())
    if (total === 0) {
      throw new Error(
        'No tasks found. Create tasks with orchestration.taskCreate before running the coordinator.'
      )
    }
    this.opts.onLog(`Found ${total} tasks in DAG`)
    this.state.phase = 'dispatching'
  }

  private async tick(): Promise<boolean> {
    this.processMessages()
    this.processEscalations()
    reblockTasksWithPendingGates(this.db)
    await this.dispatchReadyTasks()
    return this.checkConvergence()
  }

  private processMessages(): void {
    const messages = this.db.inbox.getUnreadMessages(this.opts.coordinatorHandle)
    if (messages.length === 0) {
      return
    }

    for (const msg of messages) {
      switch (msg.type) {
        case 'worker_done':
          this.handleLifecycleMessage(msg)
          break
        case 'escalation':
          this.handleEscalation(msg)
          break
        case 'decision_gate':
          openDecisionGateFromMessage(this.db, msg, this.opts.onLog)
          break
        case 'status':
          this.opts.onLog(`Status from ${msg.from_handle}: ${msg.subject}`)
          break
        case 'dispatch':
        case 'heartbeat':
        case 'handoff':
        case 'merge_ready':
        case 'question':
          break
      }
    }

    this.db.inbox.markAsRead(
      messages.map((m) => m.id),
      { kind: 'orca' }
    )
  }

  private handleLifecycleMessage(msg: MessageRow): void {
    const result = reconcileLifecycleMessage(this.db, msg, this.opts.onLog)
    if (result.action === 'completed') {
      if (!this.state.completedTasks.includes(result.taskId)) {
        this.state.completedTasks.push(result.taskId)
      }
      return
    }
    if (result.action === 'failed' && !this.state.failedTasks.includes(result.taskId)) {
      this.state.failedTasks.push(result.taskId)
    }
  }

  private handleEscalation(msg: MessageRow): void {
    this.opts.onLog(`Escalation from ${msg.from_handle}: ${msg.subject}`)
    this.state.escalations.push(msg)

    const circuitBrokenTaskId = applyEscalationToDispatch(this.db, msg, this.opts.onLog)
    if (circuitBrokenTaskId) {
      this.state.failedTasks.push(circuitBrokenTaskId)
    }
  }

  private processEscalations(): void {}

  private async dispatchReadyTasks(): Promise<void> {
    this.state.phase = 'dispatching'
    const readyTasks = this.db.tasks.listTasks({ ready: true })
    if (readyTasks.length === 0) {
      return
    }

    const dispatchedCount = this.db.tasks.countTasksWithStatus('dispatched')
    let slotsAvailable = this.opts.maxConcurrent - dispatchedCount
    if (slotsAvailable <= 0) {
      return
    }

    const terminals = await listAvailableWorkerTerminals(
      this.db,
      this.runtime,
      this.opts.coordinatorHandle,
      this.opts.worktree
    )
    if (terminals === null) {
      return
    }
    if (terminals.length === 0 && slotsAvailable > 0) {
      // Create at most one terminal per tick to avoid a spawn burst.
      try {
        const created = await this.runtime.parts.launches.createTerminal(this.opts.worktree, {
          title: `Worker: ${sliceAtCodeUnitLimit(readyTasks[0].spec, 40)}`
        })
        terminals.push(created.handle)
        this.opts.onLog(`Created worker terminal ${created.handle}`)
      } catch (err) {
        this.opts.onLog(`Failed to create terminal: ${String(err)}`)
        return
      }
    }

    // Use one fetched base snapshot for every dispatch in the tick.
    const baseDrift: WorktreeDrift = this.opts.worktree
      ? await this.runtime.parts.workspaces.probeWorktreeDrift(this.opts.worktree).catch((err) => {
          this.opts.onLog(`probeWorktreeDrift failed for ${this.opts.worktree}: ${err}`)
          return null
        })
      : null

    for (const task of readyTasks) {
      if (slotsAvailable <= 0 || terminals.length === 0) {
        break
      }

      const targetHandle = terminals.shift()!
      slotsAvailable--

      try {
        const result = await dispatchTaskToWorker({
          db: this.db,
          runtime: this.runtime,
          task,
          targetHandle,
          baseDrift,
          coordinatorHandle: this.opts.coordinatorHandle,
          worktree: this.opts.worktree,
          nestedWorkerMaxDepth:
            this.runtime.getNestedWorkerMaxDepth?.() ?? NESTED_WORKER_MAX_DEPTH_DEFAULT,
          onLog: this.opts.onLog,
          onCircuitBroken: (taskId) => this.state.failedTasks.push(taskId),
          starter:
            this.db.coordinatorRuns.getCoordinatorRun(this.state.runId)?.starter_person ?? null
        })
        if (result === 'stale-base-refused') {
          terminals.unshift(targetHandle)
          slotsAvailable++
        } else {
          this.state.phase = 'monitoring'
        }
      } catch (err) {
        this.opts.onLog(`Failed to dispatch task ${task.id}: ${String(err)}`)
      }
    }
  }

  private checkConvergence(): boolean {
    const convergence = evaluateDagConvergence(this.db, this.opts.onLog)
    if (convergence === 'all-done') {
      this.state.phase = 'done'
    }
    return convergence !== 'active'
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      setTimeout(resolve, ms)
    })
  }
}
