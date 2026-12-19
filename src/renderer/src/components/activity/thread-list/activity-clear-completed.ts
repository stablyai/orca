import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { isOrphanedActivityWorktree } from '../events/activity-standalone-worktree'
import { activityThreadStatusId } from '../threads/activity-thread-presentation'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { readWebChatMark } from '@/store/slices/agent-status/structured-sessions/chat-read-mark-aliases'

export type ClearCompletedActivityPlan = {
  /** Panes whose activity gets a cleared-at cutoff stamped. */
  cutoffPatch: Record<string, number | null>
  /** Effective prior cutoffs, or null when absent. */
  restorePatch: Record<string, number | null>
  clearedThreadCount: number
}

/** Finished outcomes are clearable only without fresh live work/monitoring/attention. */
export function isClearableActivityThread(thread: AgentPaneThread): boolean {
  // A chat whose workspace was deleted has nowhere to resume, so it must always be dismissible.
  if (isOrphanedActivityWorktree(thread.worktree)) {
    return true
  }
  const id = activityThreadStatusId(thread)
  // A failed main agent can still own running subagents; retain that live thread.
  if (thread.currentAgentState) {
    return false
  }
  return id === 'done' || id === 'failed' || id === 'interrupted' || id === 'unconfirmed'
}

export function planClearCompletedActivity(
  threads: readonly AgentPaneThread[],
  state: {
    activityClearedAtByPaneKey: Record<string, number>
  },
  now: number = Date.now(),
  isClearable: (thread: AgentPaneThread) => boolean = isClearableActivityThread
): ClearCompletedActivityPlan {
  const cutoffPatch: Record<string, number | null> = {}
  const restorePatch: Record<string, number | null> = {}
  let clearedThreadCount = 0
  for (const thread of threads) {
    if (!isClearable(thread)) {
      continue
    }
    clearedThreadCount += 1
    const previousCutoff =
      readWebChatMark(state, 'activityClearedAtByPaneKey', thread.paneKey) ?? null
    // Stamp at least `now` so clearing an old row ranks as recent under the 500-entry hydration cap;
    // a host clock ahead of ours can date history past `now`, so the cutoff covers the newest entry too.
    const newestEvent = thread.events.reduce(
      (newest, event) => Math.max(newest, event.timestamp),
      0
    )
    cutoffPatch[thread.paneKey] = Math.max(
      previousCutoff ?? 0,
      thread.latestTimestamp,
      newestEvent,
      now
    )
    restorePatch[thread.paneKey] = previousCutoff
  }
  return { cutoffPatch, restorePatch, clearedThreadCount }
}

/** Clear one completed thread immediately; bulk clearing owns the undo toast. */
export function clearActivityThread(thread: AgentPaneThread, now?: number): boolean {
  const state = useAppStore.getState()
  const plan = planClearCompletedActivity([thread], state, now)
  if (plan.clearedThreadCount === 0) {
    return false
  }
  state.applyActivityClearedAt(plan.cutoffPatch)
  return true
}

/** Persist per-pane cutoffs; undo restores only cutoffs this action still owns. */
export function clearCompletedActivity(threads: readonly AgentPaneThread[]): boolean {
  const state = useAppStore.getState()
  const plan = planClearCompletedActivity(threads, state)
  if (plan.clearedThreadCount === 0) {
    return false
  }
  state.applyActivityClearedAt(plan.cutoffPatch)
  toast(
    translate(
      'auto.components.activity.clearCompleted.cleared',
      'Cleared {{count}} completed agents',
      { count: plan.clearedThreadCount, defaultValue_one: 'Cleared {{count}} completed agent' }
    ),
    {
      action: {
        label: translate('auto.components.activity.clearCompleted.undo', 'Undo'),
        onClick: () => {
          const current = useAppStore.getState()
          const restorePatch: Record<string, number | null> = {}
          for (const paneKey of Object.keys(plan.restorePatch)) {
            if (current.activityClearedAtByPaneKey[paneKey] === plan.cutoffPatch[paneKey]) {
              restorePatch[paneKey] = plan.restorePatch[paneKey] ?? null
            }
          }
          current.applyActivityClearedAt(restorePatch)
        }
      }
    }
  )
  return true
}
