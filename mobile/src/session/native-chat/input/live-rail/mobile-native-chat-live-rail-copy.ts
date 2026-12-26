import type { Translate } from '../../../../i18n/mobile-i18n'
import type { WorkerDockEntry } from '../../../../../../src/shared/orchestration/dock/worker-dock'
import {
  workerActivityBadgeLabel,
  workerDockActivityBadge
} from '../../../../../../src/shared/orchestration/workers/worker-activity-badge'
import { mobileAgentChildRowName } from '../../../../worktree/agent-lineage/mobile-agent-child-row-text'
import type {
  LiveRailPill,
  LiveRailTask,
  LiveRailWorker
} from './mobile-native-chat-live-rail-model'

/** "6:30", or "1:02:03" past an hour: a running clock, read at a glance. */
export function liveRailClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = String(total % 60).padStart(2, '0')
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`
}

export function liveRailWorkerName(worker: Pick<WorkerDockEntry, 'title' | 'name'>): string {
  return worker.title || worker.name
}

function workerStateWords(t: Translate, state: WorkerDockEntry['state']): string | null {
  switch (state) {
    case 'waiting':
    case 'coordinator':
      return t('components.native-chat.workerDock.coordinator', 'Waiting on coordinator')
    case 'starting':
      return t('components.native-chat.workerDock.starting', 'Starting')
    case 'idle':
      return t('components.native-chat.workerDock.idle', 'Idle')
    case 'saving':
      return t('components.native-chat.workerDock.saving', 'Saving result…')
    case 'failed':
      return t('components.native-chat.workerDock.failed', 'Failed')
    case 'unexpected':
      return t('components.native-chat.workerDock.unexpected', 'Stopped unexpectedly')
    case 'stopping':
      return t('components.native-chat.workerDock.stopping', 'Stopping…')
    // The host can't tell whether it still works.
    case 'unavailable':
      return t('components.native-chat.workerDock.unavailable', 'Status unknown')
    default:
      return null
  }
}

/** A worker's second line: what it asks, why it failed, its own note, or its state. */
export function liveRailWorkerDetail(t: Translate, worker: LiveRailWorker): string {
  const question = worker.question?.trim()
  if (question) {
    return t('chat.liveRail.asks', 'Needs you: {{value0}}', { value0: question })
  }
  const failed = worker.state === 'failed' || worker.state === 'unexpected'
  const reason = failed ? worker.reason?.trim() : null
  const badge = workerDockActivityBadge(worker)
  return (
    reason ||
    (worker.state === 'running' ? worker.progressNote?.trim() : null) ||
    (badge ? workerActivityBadgeLabel(badge, t) : null) ||
    workerStateWords(t, worker.state) ||
    t('chat.liveRail.working', 'Working')
  )
}

/** Where the worker runs, in the words the row shows; null when the host did not say. */
function liveRailWorkerPlace(t: Translate, worker: LiveRailWorker): string | null {
  const where = worker.where
  if (!where) {
    return worker.placement?.host ?? null
  }
  switch (where.kind) {
    case 'local':
      return t('components.native-chat.workerDock.thisComputer', 'This computer')
    case 'pool':
      return where.pool
        ? t('components.native-chat.workerDock.poolNamedPod', '{{pool}} pod', { pool: where.pool })
        : t('components.native-chat.workerDock.poolPod', 'Pool pod')
    case 'host':
      return where.name ?? t('components.native-chat.workerDock.pairedHost', 'Paired host')
  }
}

/** The sheet's worker line: its detail with where it runs, when the host says; a question stays alone. */
export function liveRailWorkerPlacedDetail(t: Translate, worker: LiveRailWorker): string {
  const state = liveRailWorkerDetail(t, worker)
  const place = worker.question?.trim() ? null : liveRailWorkerPlace(t, worker)
  return place
    ? t('components.native-chat.workerDock.statePlace', '{{state}} · {{place}}', { state, place })
    : state
}

export function liveRailTaskName(t: Translate, task: LiveRailTask): string {
  return mobileAgentChildRowName(task.row, t)
}

/** What a pill stands for in full, for screen readers, however few words its glyph has room for. */
export function liveRailPillLabel(
  t: Translate,
  pill: LiveRailPill,
  context: { planStep: string | null; tasks: readonly LiveRailTask[] }
): string | null {
  const category =
    pill.kind === 'plan'
      ? t('chat.liveRail.planSection', 'Plan')
      : liveRailPillWords(t, { ...pill, words: 'kind', task: null, worker: null }, context)
  const name =
    pill.kind === 'plan'
      ? context.planStep
      : pill.task
        ? liveRailTaskName(t, pill.task)
        : pill.worker
          ? liveRailWorkerName(pill.worker)
          : null
  return [category, name].filter(Boolean).join(', ') || null
}

/** The words beside a pill's glyph, by how much room the rail gives it. */
export function liveRailPillWords(
  t: Translate,
  pill: LiveRailPill,
  context: { planStep: string | null; tasks: readonly LiveRailTask[] }
): string | null {
  const count = pill.count
  if (pill.words === 'none') {
    return null
  }
  if (pill.words === 'count') {
    return String(count)
  }
  switch (pill.kind) {
    case 'finished':
    case 'workflows': {
      const named =
        pill.kind === 'finished'
          ? t('chat.liveRail.doneCount', '{{count}} done', { count })
          : t('chat.liveRail.workflowCount', '{{count}} workflows', {
              count,
              defaultValue_one: '{{count}} workflow'
            })
      return pill.failures
        ? `${named} · ${t('chat.liveRail.failedCount', '{{count}} failed', { count: pill.failures })}`
        : named
    }
    case 'failed':
      return count === 1
        ? t('chat.liveRail.failed', 'Failed')
        : t('chat.liveRail.failedCount', '{{count}} failed', { count })
    case 'needs-you':
      return count === 1
        ? t('chat.liveRail.needsYou', 'Needs you')
        : t('chat.liveRail.needYouCount', '{{count}} need you', { count })
    case 'plan':
      return context.planStep
    case 'tasks':
      if (pill.task) {
        return liveRailTaskName(t, pill.task)
      }
      if (count === 0) {
        return t('chat.liveRail.running', 'Running')
      }
      // "2 commands" when every task is one, "3 tasks" otherwise.
      return context.tasks.every((task) => task.row.kind === 'command')
        ? t('chat.liveRail.commandCount', '{{count}} commands', {
            count,
            defaultValue_one: '{{count}} command'
          })
        : t('chat.liveRail.taskCount', '{{count}} tasks', {
            count,
            defaultValue_one: '{{count}} task'
          })
    case 'workers':
      return pill.worker
        ? liveRailWorkerName(pill.worker)
        : t('chat.liveRail.workerCount', '{{count}} workers', {
            count,
            defaultValue_one: '{{count}} worker'
          })
  }
}
