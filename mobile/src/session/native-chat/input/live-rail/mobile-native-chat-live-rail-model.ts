import type { WorkflowRunView } from '../../../../../../src/shared/agent-status/presentation/workflow-run-view'
import type { AgentChildRowModel } from '../../../../../../src/shared/agent-status/presentation/agent-child-row-model'
import type { WorkerDockEntry } from '../../../../../../src/shared/orchestration/dock/worker-dock'
import {
  nativeChatCompletedTaskCount,
  type NativeChatTaskList
} from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list'

/** A worker as the rail reads it: an open approval marks it as waiting on you. */
export type LiveRailWorker = WorkerDockEntry & { question?: string }
/** A background task's row and the id its Stop names, or null when it can't be stopped. */
export type LiveRailTask = { row: AgentChildRowModel; stopId: string | null }

/** A workflow run with a progress snapshot, running or ended. */
export type LiveRailWorkflow = {
  id: string
  title: string
  run: WorkflowRunView
  /** Why a failed run failed, as the provider said it. */
  error: string | null
  startedAt: number
  /** What its running row says of itself when it waits on something. */
  waiting: boolean
  /** Its running row, which keeps the Stop it has as a task; null once it ended. */
  task: LiveRailTask | null
  /** The run is over; one that only lost contact is not. */
  ended: boolean
  /** Agents it finished, counted once it ended. */
  done: number
  /** Failures still worth a mark on the rail: an old run's are its row's to tell. */
  failures: number
}

export type LiveRailWork = {
  workflows: readonly LiveRailWorkflow[]
  tasks: readonly LiveRailTask[]
  /** Agents that ended well, until the next send. */
  finished: readonly LiveRailTask[]
  /** The host says work runs that it doesn't list. */
  unlisted: boolean
  workers: readonly LiveRailWorker[]
  plan: NativeChatTaskList | null
}

export type LiveRailPillKind =
  | 'failed'
  | 'needs-you'
  | 'plan'
  | 'workflows'
  | 'tasks'
  | 'workers'
  | 'finished'

/** What a pill says beside its glyph: the one thing's name, its kind and count, a bare count, or nothing. */
export type LiveRailWords = 'name' | 'kind' | 'count' | 'none'

export type LiveRailPill = {
  kind: LiveRailPillKind
  count: number
  words: LiveRailWords
  /** The oldest start among its work, on the clock its rows are stamped with; null hides the time. */
  startedAt: number | null
  /** The only pill: it fills the row, and when it stands for one stoppable task, carries its Stop. */
  lone: boolean
  task: LiveRailTask | null
  worker: LiveRailWorker | null
  /** The workers its logos show. */
  agents: readonly LiveRailWorker[]
  /** Failed workflow agents, at least one when a run itself failed: a workflows pill reads red. */
  failures: number
}

/** Failed for good: an unexpected exit whose dispatch is still open has not settled yet. */
export function liveRailWorkerFailed(
  worker: Pick<WorkerDockEntry, 'state' | 'settlement'>
): boolean {
  return worker.state === 'failed' || (worker.state === 'unexpected' && Boolean(worker.settlement))
}

/** As the desktop's Move: a running worker this chat owns, not already settling or stopping. */
export function liveRailWorkerMovable(worker: LiveRailWorker): boolean {
  const failed = worker.state === 'failed' || worker.state === 'unexpected'
  return (
    worker.kind === 'worker' &&
    worker.ownerActionsAvailable !== false &&
    (!failed || (worker.state === 'unexpected' && !worker.settlement)) &&
    worker.stoppable &&
    worker.state !== 'saving' &&
    worker.state !== 'stopping'
  )
}

export function liveRailPlanDone(plan: NativeChatTaskList): number {
  return nativeChatCompletedTaskCount(plan)
}

function oldest(starts: readonly number[]): number | null {
  const known = starts.filter((start) => start > 0)
  return known.length ? Math.min(...known) : null
}

function pill(kind: LiveRailPillKind, count: number, fields: Partial<LiveRailPill>): LiveRailPill {
  return {
    kind,
    count,
    words: count === 1 ? 'name' : 'kind',
    startedAt: null,
    lone: false,
    task: null,
    worker: null,
    agents: [],
    failures: 0,
    ...fields
  }
}

function agentCount(rows: readonly AgentChildRowModel[]): number {
  return rows.reduce((sum, row) => sum + 1 + agentCount(row.owned), 0)
}

/** Whether everything listed is over: only finished work is left to read. */
export function liveRailOnlyFinished(work: LiveRailWork): boolean {
  return (
    work.workflows.length + work.finished.length > 0 &&
    work.workflows.every((workflow) => workflow.ended) &&
    !work.plan?.tasks.some(({ status }) => status === 'pending' || status === 'in_progress') &&
    !work.tasks.length &&
    !work.unlisted &&
    !work.workers.length
  )
}

/** One pill per kind of live work, what needs you first. Three or more drop their times and the
 *  plan's words; four or more say only counts. A lone pill fills the row and offers its Stop. */
export function liveRailPills(work: LiveRailWork): LiveRailPill[] {
  const failed = work.workers.filter(liveRailWorkerFailed)
  const live = work.workers.filter((worker) => !liveRailWorkerFailed(worker))
  const asking = live.filter((worker) => worker.state === 'needs-you')
  const pills: LiveRailPill[] = []
  if (failed.length) {
    pills.push(
      pill('failed', failed.length, { worker: failed.length === 1 ? failed[0] : null, agents: [] })
    )
  }
  if (asking.length) {
    pills.push(
      pill('needs-you', asking.length, {
        worker: asking.length === 1 ? asking[0] : null,
        agents: asking
      })
    )
  }
  if (work.plan && work.plan.tasks.length) {
    pills.push(pill('plan', work.plan.tasks.length, { words: 'name' }))
  }
  // Finished work speaks only once nothing of its kind runs; ended runs' failures always do.
  const failures = work.workflows.reduce((sum, workflow) => sum + workflow.failures, 0)
  const open = work.workflows.filter((workflow) => !workflow.ended)
  const settled = !open.length && (failures > 0 || (!work.tasks.length && !work.unlisted))
  const done =
    work.workflows.reduce((sum, workflow) => sum + workflow.done, 0) +
    agentCount(work.finished.map((task) => task.row))
  if (settled && done) {
    pills.push(pill('finished', done, { words: 'kind', failures }))
  } else if (open.length || (settled && work.workflows.length)) {
    const running = open.filter((workflow) => workflow.run.state === 'running')
    const shown = open.length ? open : work.workflows
    pills.push(
      pill('workflows', shown.length, {
        words: 'kind',
        task: shown.length === 1 ? shown[0].task : null,
        startedAt: oldest(running.map((workflow) => workflow.startedAt)),
        failures
      })
    )
  }
  if (work.tasks.length || work.unlisted) {
    const only = work.tasks.length === 1 && !work.unlisted ? work.tasks[0] : null
    pills.push(
      pill('tasks', work.tasks.length, {
        words: only ? 'name' : 'kind',
        task: only,
        startedAt: oldest(work.tasks.map((task) => task.row.firstObservedAt))
      })
    )
  }
  // While one asks, its pill stands for the workers.
  if (live.length && !asking.length) {
    pills.push(
      pill('workers', live.length, {
        worker: live.length === 1 ? live[0] : null,
        agents: live,
        startedAt: oldest(live.map((worker) => worker.startedAt ?? 0))
      })
    )
  }
  if (pills.length >= 3) {
    for (const each of pills) {
      each.startedAt = null
      if (each.kind === 'plan') {
        each.words = 'none'
      }
    }
  }
  if (pills.length >= 4) {
    for (const each of pills) {
      if (['workflows', 'tasks', 'workers', 'finished'].includes(each.kind)) {
        each.words = 'count'
      }
    }
  }
  if (pills.length === 1) {
    pills[0].lone = true
  }
  return pills
}

/** The lone pill's Stop target, if it stands for exactly one task that can stop. Workers stop on
 *  the desktop: the host doesn't take a worker's Stop from a phone. */
export function liveRailLoneStop(only: LiveRailPill): { task: LiveRailTask } | null {
  const stoppable = only.kind === 'tasks' || only.kind === 'workflows'
  return only.lone && stoppable && only.task?.stopId ? { task: only.task } : null
}
