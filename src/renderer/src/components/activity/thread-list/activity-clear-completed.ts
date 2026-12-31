import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { agentStatusAuthorityObservedAt } from '#shared/agent-status/contracts/agent-status-freshness'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { activityThreadStatusId } from '../threads/activity-thread-presentation'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { readWebChatMark } from '@/store/slices/agent-status/structured-sessions/chat-read-mark-aliases'

type ClearCompletedActivityPlan = {
  /** Panes whose activity gets a cleared-at cutoff stamped. */
  cutoffPatch: Record<string, number | null>
  /** Effective prior cutoffs, or null when absent. */
  restorePatch: Record<string, number | null>
  /** Visible threads cleared (cascaded hidden children share the patch without inflating the toast count). */
  clearedThreadCount: number
}

export type HiddenChildClearScope = {
  /** Filter-matching threads excluded from visibleThreads solely by child-agent folding. */
  hiddenCandidates: readonly AgentPaneThread[]
  parentPaneKeyByChild: ReadonlyMap<string, string>
}

/** Finished outcomes are clearable only without fresh live work/monitoring/attention. */
export function isClearableActivityThread(thread: AgentPaneThread): boolean {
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
    agentStatusByPaneKey?: ReadonlyMap<string, AgentStatusEntry>
  },
  now: number = Date.now(),
  isClearable: (thread: AgentPaneThread) => boolean = isClearableActivityThread,
  hiddenChildren?: HiddenChildClearScope
): ClearCompletedActivityPlan {
  const cutoffPatch: Record<string, number | null> = {}
  const restorePatch: Record<string, number | null> = {}
  const clearedPaneKeys = new Set<string>()
  const stampCutoff = (thread: AgentPaneThread): void => {
    clearedPaneKeys.add(thread.paneKey)
    const previousCutoff =
      readWebChatMark(state, 'activityClearedAtByPaneKey', thread.paneKey) ?? null
    // A mirrored agent's next turn can precede our wall clock. Keep its cutoff on the host's
    // clock, even when clearing a finished row. Local finished clears still rank by clear time.
    // Clock-only reports leave the card cached. Include those already received for this state.
    const displayed = thread.currentAgentEntry ?? thread.paneEntry
    const latest = state.agentStatusByPaneKey?.get(thread.paneKey)
    const source =
      latest &&
      latest.state === displayed?.state &&
      latest.stateStartedAt === displayed.stateStartedAt
        ? latest
        : displayed
    const cutoff =
      source && (thread.currentAgentEntry || source.mirroredEvidenceReceivedAt !== undefined)
        ? agentStatusAuthorityObservedAt(source)
        : now
    cutoffPatch[thread.paneKey] = Math.max(previousCutoff ?? 0, thread.latestTimestamp, cutoff)
    restorePatch[thread.paneKey] = previousCutoff
  }

  for (const thread of threads) {
    if (isClearable(thread) && !clearedPaneKeys.has(thread.paneKey)) {
      stampCutoff(thread)
    }
  }
  const clearedThreadCount = clearedPaneKeys.size

  if (clearedThreadCount > 0 && hiddenChildren && hiddenChildren.hiddenCandidates.length > 0) {
    const childrenByParent = new Map<string, AgentPaneThread[]>()
    for (const thread of hiddenChildren.hiddenCandidates) {
      if (clearedPaneKeys.has(thread.paneKey) || !isClearable(thread)) {
        continue
      }
      const parentKey = hiddenChildren.parentPaneKeyByChild.get(thread.paneKey)
      if (!parentKey) {
        continue
      }
      const siblings = childrenByParent.get(parentKey)
      if (siblings) {
        siblings.push(thread)
      } else {
        childrenByParent.set(parentKey, [thread])
      }
    }

    const pending = [...clearedPaneKeys]
    for (let i = 0; i < pending.length; i += 1) {
      const children = childrenByParent.get(pending[i])
      if (!children) {
        continue
      }
      for (const child of children) {
        if (!clearedPaneKeys.has(child.paneKey)) {
          stampCutoff(child)
          pending.push(child.paneKey)
        }
      }
    }
  }

  return { cutoffPatch, restorePatch, clearedThreadCount }
}

/** Clear one completed thread immediately; bulk clearing owns the undo toast. */
export function clearActivityThread(
  thread: AgentPaneThread,
  now?: number,
  hiddenChildren?: HiddenChildClearScope
): boolean {
  const state = useAppStore.getState()
  const plan = planClearCompletedActivity([thread], state, now, undefined, hiddenChildren)
  if (plan.clearedThreadCount === 0) {
    return false
  }
  state.applyActivityClearedAt(plan.cutoffPatch)
  return true
}

export type ClearActivityThreads = (
  threads: readonly AgentPaneThread[],
  intent?: 'completed' | 'dismiss'
) => void

/** Persist per-pane cutoffs; undo restores only cutoffs this action still owns. */
export function clearActivityThreads(
  threads: readonly AgentPaneThread[],
  hiddenChildren?: HiddenChildClearScope,
  intent: 'completed' | 'dismiss' = 'completed'
): boolean {
  const state = useAppStore.getState()
  // Only explicitly dismissed rows may be live. A folded child still has to be finished.
  const dismissed = intent === 'dismiss' ? new Set(threads) : null
  const plan = planClearCompletedActivity(
    threads,
    state,
    undefined,
    dismissed ? (thread) => dismissed.has(thread) || isClearableActivityThread(thread) : undefined,
    hiddenChildren
  )
  if (plan.clearedThreadCount === 0) {
    return false
  }
  state.applyActivityClearedAt(plan.cutoffPatch)
  toast(
    dismissed
      ? translate('activityInbox.clearedFromList', 'Cleared from list')
      : translate(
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
