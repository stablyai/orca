import { OrchestrationStore } from '../orchestration-store'
import type { DecisionGateRow, DispatchContextRow, GateStatus } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { generateId } from '../generated-id'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import { DISPATCH_CONTEXT_COLUMN_LIST, everyColumnOf } from '../row-column-lists'
import { remoteHoldOnTask } from '../remote-owned/remote-placements'
import { unmetTaskDependencies } from '../../coordinator/dispatch/task-dispatch-refusal'

const DECISION_GATE_COLUMN_LIST = everyColumnOf<DecisionGateRow>()([
  'id',
  'run_id',
  'task_id',
  'question',
  'options',
  'status',
  'resolution',
  'created_at',
  'resolved_at'
])

export class DecisionGateStore extends OrchestrationStore {
  createGate(gate: {
    taskId: string
    question: string
    options?: string[]
    requester?: { handle: string; paneKey?: string | null; dispatchId: string }
  }): DecisionGateRow {
    return this.notifyCrewAfter('createGate', gate, () => {
      this.db.exec('SAVEPOINT create_gate')
      try {
        const task = this.orchestration.tasks.getTask(gate.taskId)
        if (!task) {
          throw new OrchestrationError(
            'lifecycle_not_found',
            `Task ${gate.taskId} was not found while creating a decision gate.`,
            { taskId: gate.taskId }
          )
        }
        const runId = task.run_id
        this.orchestration.runs.requireRun(runId)
        const rawActive = this.db
          .prepare(
            `SELECT ${DISPATCH_CONTEXT_COLUMN_LIST} FROM dispatch_contexts
         WHERE task_id = ? AND status IN ('pending', 'dispatched')
         ORDER BY rowid DESC LIMIT 1`
          )
          .get(gate.taskId)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The schema-pinned complete Dispatch projection returns one Dispatch row or undefined; the adapter exposes unknown.
        const active = rawActive as DispatchContextRow | undefined
        if (
          gate.requester &&
          (!active ||
            active.id !== gate.requester.dispatchId ||
            !this.orchestration.dispatchLookup.isDispatchMessageSender({
              dispatchId: active.id,
              handle: gate.requester.handle,
              paneKey: gate.requester.paneKey,
              allowCanonicalDispatchHandle: true
            }))
        ) {
          throw new OrchestrationError(
            'consumer_fenced',
            `Terminal ${gate.requester.handle} does not own the active Dispatch for Task ${gate.taskId}.`,
            { taskId: gate.taskId, dispatchId: active?.id }
          )
        }
        const localWorker = this.db
          .prepare(
            `SELECT active.id
         FROM dispatch_contexts active
         JOIN worker_dispatches worker ON worker.dispatch_id = active.id
         WHERE active.task_id = ? AND active.status IN ('pending', 'dispatched')
           AND worker.state NOT IN ('failed', 'succeeded', 'stopped', 'abandoned')
         ORDER BY active.rowid DESC LIMIT 1`
          )
          .get(gate.taskId) as { id: string } | undefined
        // A worker a paired server runs for the Task holds it exactly as a local one does.
        const remote = remoteHoldOnTask(this.orchestration, gate.taskId)
        const activeWorker =
          localWorker ??
          (remote?.liveWorker
            ? { id: remote.dispatchId ?? '(a start on a paired server)' }
            : undefined)
        if (activeWorker) {
          throw new OrchestrationError(
            'task_not_startable',
            `Task ${gate.taskId} cannot open a gate while supervised Dispatch ${activeWorker.id} is active; stop or settle its worker first.`,
            { taskId: gate.taskId, dispatchId: activeWorker.id }
          )
        }
        const id = generateId('gate')
        const optionsJson = JSON.stringify(gate.options ?? [])
        this.db
          .prepare(
            'INSERT INTO decision_gates (id, run_id, task_id, question, options) VALUES (?, ?, ?, ?, ?)'
          )
          .run(id, runId, gate.taskId, gate.question, optionsJson)
        this.orchestration.dispatchCompletion.completeActiveDispatchesForTask(gate.taskId)
        // Finished work stays finished: blocking it would let the answer reopen it.
        if (task.status !== 'completed') {
          transitionLifecycleWithDb(this.db, {
            entity: 'task',
            id: gate.taskId,
            from: task.status,
            to: 'blocked'
          })
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DECISION_GATE_COLUMN_LIST names every DecisionGateRow column.
        const created = this.db
          .prepare(`SELECT ${DECISION_GATE_COLUMN_LIST} FROM decision_gates WHERE id = ?`)
          .get(id) as DecisionGateRow | undefined
        this.db.exec('RELEASE create_gate')
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row was just inserted in this savepoint.
        return created as DecisionGateRow
      } catch (error) {
        this.db.exec('ROLLBACK TO create_gate')
        this.db.exec('RELEASE create_gate')
        throw error
      }
    })
  }

  resolveGate(gateId: string, resolution: string): DecisionGateRow | undefined {
    return this.notifyCrewAfter('resolveGate', gateId, () => {
      this.db.exec('SAVEPOINT resolve_gate')
      try {
        // First answer wins: only a pending gate is claimed, and replaying the stored answer is a no-op.
        const claimed = this.db
          .prepare(
            "UPDATE decision_gates SET status = 'resolved', resolution = ?, resolved_at = datetime('now') WHERE id = ? AND status = 'pending'"
          )
          .run(resolution, gateId)
        const gate = this.getGate(gateId)
        if (gate && claimed.changes === 1) {
          // The answer lifts only the gate's block, once no other gate holds the task; a task that
          // moved on (dispatched, completed, failed) keeps its status. Unfinished deps wait in pending.
          const task = this.orchestration.tasks.getTask(gate.task_id)
          if (
            task?.status === 'blocked' &&
            !this.listGates({ taskId: task.id }).some((taskGate) => taskGate.status === 'pending')
          ) {
            const hasUnmetDeps = unmetTaskDependencies(this.orchestration, task).length > 0
            this.orchestration.taskStatus.updateTaskStatus(
              task.id,
              hasUnmetDeps ? 'pending' : 'ready'
            )
          }
        } else if (gate && !(gate.status === 'resolved' && gate.resolution === resolution)) {
          throw new OrchestrationError(
            'answer_conflict',
            `Gate ${gateId} is already ${gate.status}${gate.resolution ? ` with resolution: ${gate.resolution}` : ''}`,
            { gateId, status: gate.status, resolution: gate.resolution }
          )
        }
        this.db.exec('RELEASE resolve_gate')
        return gate
      } catch (error) {
        this.db.exec('ROLLBACK TO resolve_gate')
        this.db.exec('RELEASE resolve_gate')
        throw error
      }
    })
  }

  timeoutGate(gateId: string): DecisionGateRow | undefined {
    return this.notifyCrewAfter('timeoutGate', gateId, () => {
      this.db
        .prepare(
          // A late timeout must not overwrite an already resolved gate.
          "UPDATE decision_gates SET status = 'timeout', resolved_at = datetime('now') WHERE id = ? AND status = 'pending'"
        )
        .run(gateId)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DECISION_GATE_COLUMN_LIST names every DecisionGateRow column.
      return this.db
        .prepare(`SELECT ${DECISION_GATE_COLUMN_LIST} FROM decision_gates WHERE id = ?`)
        .get(gateId) as DecisionGateRow | undefined
    })
  }

  listGates(filter?: { taskId?: string; status?: GateStatus }): DecisionGateRow[] {
    if (filter?.taskId && filter?.status) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DECISION_GATE_COLUMN_LIST names every DecisionGateRow column.
      return this.db
        .prepare(
          `SELECT ${DECISION_GATE_COLUMN_LIST} FROM decision_gates WHERE task_id = ? AND status = ? ORDER BY created_at`
        )
        .all(filter.taskId, filter.status) as DecisionGateRow[]
    }
    if (filter?.taskId) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DECISION_GATE_COLUMN_LIST names every DecisionGateRow column.
      return this.db
        .prepare(
          `SELECT ${DECISION_GATE_COLUMN_LIST} FROM decision_gates WHERE task_id = ? ORDER BY created_at`
        )
        .all(filter.taskId) as DecisionGateRow[]
    }
    if (filter?.status) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DECISION_GATE_COLUMN_LIST names every DecisionGateRow column.
      return this.db
        .prepare(
          `SELECT ${DECISION_GATE_COLUMN_LIST} FROM decision_gates WHERE status = ? ORDER BY created_at`
        )
        .all(filter.status) as DecisionGateRow[]
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DECISION_GATE_COLUMN_LIST names every DecisionGateRow column.
    return this.db
      .prepare(`SELECT ${DECISION_GATE_COLUMN_LIST} FROM decision_gates ORDER BY created_at`)
      .all() as DecisionGateRow[]
  }

  getGate(id: string): DecisionGateRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DECISION_GATE_COLUMN_LIST names every DecisionGateRow column.
    return this.db
      .prepare(`SELECT ${DECISION_GATE_COLUMN_LIST} FROM decision_gates WHERE id = ?`)
      .get(id) as DecisionGateRow | undefined
  }
}
