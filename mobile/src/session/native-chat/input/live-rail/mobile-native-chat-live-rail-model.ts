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

export type LiveRailWork = {
  tasks: readonly LiveRailTask[]
  /** The host says work runs that it doesn't list. */
  unlisted: boolean
  workers: readonly LiveRailWorker[]
  plan: NativeChatTaskList | null
}

export type LiveRailPillKind = 'failed' | 'needs-you' | 'plan' | 'tasks' | 'workers' | 'paused'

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
}

/** Failed for good: an unexpected exit whose dispatch is still open has not settled yet. */
export function liveRailWorkerFailed(
  worker: Pick<WorkerDockEntry, 'state' | 'settlement'>
): boolean {
  return worker.state === 'failed' || (worker.state === 'unexpected' && Boolean(worker.settlement))
}

/** Resting in a pause it declared, its assignment still open: not active work. */
export function liveRailWorkerPaused(worker: Pick<WorkerDockEntry, 'state' | 'paused'>): boolean {
  return worker.state === 'idle' && Boolean(worker.paused)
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
    ...fields
  }
}

/** One pill per kind of live work, what needs you first. Three or more drop their times and the
 *  plan's words; four or more say only counts. A lone pill fills the row and offers its Stop. */
export function liveRailPills(work: LiveRailWork): LiveRailPill[] {
  const failed = work.workers.filter(liveRailWorkerFailed)
  const open = work.workers.filter((worker) => !liveRailWorkerFailed(worker))
  const paused = open.filter(liveRailWorkerPaused)
  const live = open.filter((worker) => !liveRailWorkerPaused(worker))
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
  if (paused.length) {
    pills.push(
      pill('paused', paused.length, {
        worker: paused.length === 1 ? paused[0] : null,
        agents: paused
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
      if (each.kind === 'tasks' || each.kind === 'workers' || each.kind === 'paused') {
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
  return only.lone && only.kind === 'tasks' && only.task?.stopId ? { task: only.task } : null
}
