import { getWorkerVerification } from '../worker-verification-store'
import { OrchestrationStore } from '../orchestration-store'
import { OrchestrationError } from '../../orchestration-error'
import type { TaskRow, TaskStatus } from '../orchestration-records'
import { settleActiveDispatchesForTask } from '../dispatch-context/dispatch-completion'
import { explicitTaskResult } from '../dispatch-context/dispatch-worker-result'
import { remoteHoldOnTask } from '../remote-owned/remote-placements'
import { retireNeverSentReservation } from '../remote-owned/remote-placement-hold'
import {
  beginLifecycleWriteTransaction,
  commitLifecycleWriteTransaction,
  rollbackLifecycleWriteTransaction,
  transitionLifecycleWithDb
} from '../lifecycle-transition'

const UPDATE_TASK_STATUS_SAVEPOINT = 'update_task_status'

export class TaskStatusStore extends OrchestrationStore {
  updateTaskStatus(id: string, status: TaskStatus, requestedResult?: string): TaskRow | undefined {
    return this.notifyCrewAfter('updateTaskStatus', id, () => {
      const result = explicitTaskResult(requestedResult)
      const terminalStatus = status === 'completed' || status === 'failed'
      const requiresActiveDispatch = status === 'dispatched'
      const permitsActiveDispatch = terminalStatus || requiresActiveDispatch
      // Reserve the WAL writer before lifecycle reads to avoid a stale snapshot.
      const transaction = beginLifecycleWriteTransaction(this.db, UPDATE_TASK_STATUS_SAVEPOINT)
      try {
        const task = this.orchestration.tasks.getTask(id)
        if (!task) {
          commitLifecycleWriteTransaction(this.db, transaction)
          return undefined
        }
        if (
          status === 'completed' &&
          task.status !== 'completed' &&
          getWorkerVerification(this.orchestration, id)
        ) {
          throw new OrchestrationError(
            'invalid_argument',
            'This Task requires worker verification. Complete it with a verified worker_done.'
          )
        }
        const localActive = this.db
          .prepare(
            `SELECT id FROM dispatch_contexts
         WHERE task_id = ? AND status IN ('pending', 'dispatched')
         ORDER BY rowid DESC LIMIT 1`
          )
          .get(id) as { id: string } | undefined
        if (status === 'failed' || status === 'blocked') {
          retireNeverSentReservation(this.orchestration, id)
        }
        // A Task placed on a paired server is held by its attempt there exactly as by a local one.
        const remote = remoteHoldOnTask(this.orchestration, id)
        const remoteDispatch = { id: remote?.dispatchId ?? '(a start on a paired server)' }
        const active = localActive ?? (remote?.active ? remoteDispatch : undefined)
        // A live supervised worker forbids Task reopening; a dispatched no-op remains legal (#16904).
        const reopensUnderWorker = requiresActiveDispatch && task.status !== 'dispatched'
        const activeWorker =
          terminalStatus || reopensUnderWorker
            ? ((this.db
                .prepare(
                  `SELECT active.id
             FROM dispatch_contexts active
             JOIN worker_dispatches worker ON worker.dispatch_id = active.id
             WHERE active.task_id = ? AND active.status IN ('pending', 'dispatched')
               AND worker.state NOT IN ('failed', 'succeeded', 'stopped', 'abandoned')
             ORDER BY active.rowid DESC LIMIT 1`
                )
                .get(id) as { id: string } | undefined) ??
              (remote?.liveWorker ? remoteDispatch : undefined))
            : undefined
        if (activeWorker) {
          throw new OrchestrationError(
            'task_not_startable',
            `Task ${id} cannot move to ${status} while supervised Dispatch ${activeWorker.id} is active; stop or settle its worker first.`,
            { taskId: id, dispatchId: activeWorker.id }
          )
        }
        if (requiresActiveDispatch && !active) {
          throw new OrchestrationError(
            'task_not_startable',
            `Task ${id} cannot move to dispatched without an active Dispatch.`,
            { taskId: id }
          )
        }
        if (active && !permitsActiveDispatch) {
          throw new OrchestrationError(
            'task_not_startable',
            `Task ${id} cannot move to ${status} while Dispatch ${active.id} is active.`,
            { taskId: id, dispatchId: active.id }
          )
        }
        if (task.status === status && result === undefined) {
          commitLifecycleWriteTransaction(this.db, transaction)
          return task
        }
        try {
          transitionLifecycleWithDb(this.db, {
            entity: 'task',
            id,
            from: task.status,
            to: status,
            projection: {
              result: result ?? task.result,
              completed_at: terminalStatus ? new Date().toISOString() : task.completed_at
            }
          })
        } catch (error) {
          if (!(error instanceof OrchestrationError) || error.code !== 'lifecycle_conflict') {
            throw error
          }
          const current = this.orchestration.tasks.getTask(id)
          // A concurrent identical update is idempotent; invalid lifecycle edges still fail.
          if (!current || current.status !== status) {
            throw error
          }
          commitLifecycleWriteTransaction(this.db, transaction)
          return current
        }
        if (terminalStatus) {
          settleActiveDispatchesForTask(this.orchestration, id, status, result)
        }
        if (status === 'completed') {
          this.orchestration.tasks.promoteReadyTasks(id)
        }
        const updatedTask = this.orchestration.tasks.getTask(id)
        commitLifecycleWriteTransaction(this.db, transaction)
        return updatedTask
      } catch (error) {
        rollbackLifecycleWriteTransaction(this.db, transaction)
        throw error
      }
    })
  }
}
