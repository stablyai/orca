import type { Store } from '../../persistence/loading-store/store'
import {
  automationRecoveryQueue,
  isPendingAutomationRecovery
} from '../../../shared/automations/automation-missed-occurrence-recovery'
import {
  automationRunResultIgnored,
  clearAutomationRunUnflushed,
  isAutomationRunUnflushed,
  markAutomationRunUnflushed
} from '../../persistence/scheduling-automations/automation-run-ignored-results'
import type { PublishAutomationsChanged } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import {
  isRecoveringAutomationRun,
  type AutomationDispatchResult,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'

type DurableWrite<T extends (...args: never[]) => unknown> = (
  ...args: Parameters<T>
) => Promise<ReturnType<T>>

export type OnRunAccepted = (run: AutomationRun) => void

export type AutomationRunWriter = {
  recoverMissed: DurableWrite<Store['recordMissedAutomationOccurrences']>
  createRun: DurableWrite<Store['createAutomationRun']>
  updateRun: DurableWrite<Store['updateAutomationRun']>
  commitRun: (
    result: AutomationDispatchResult,
    onAccepted?: OnRunAccepted
  ) => Promise<{ run: AutomationRun; committed: boolean }>
  repeatSkip: DurableWrite<Store['recordRepeatedAutomationSkip']>
  foldEvent: DurableWrite<Store['foldAutomationEvent']>
  advanceNextRun: DurableWrite<Store['advanceAutomationNextRun']>
}

/** Registers how to cancel a dispatched run's pending completion; returns its unregister. */
export type TrackRunCompletion = (runId: string, cancel: () => void) => () => void

/** Names the replacement Home Chat on a bot run whose queued prompt moved there. */
export type MoveRunChat = (
  run: { automationId: string; runId: string },
  from: string,
  to: string
) => Promise<void>

export type CancellableRunWriter = AutomationRunWriter & {
  trackCompletion: TrackRunCompletion
  moveChat: MoveRunChat
}

/** Publish after durable writes so clients observe progress without an open Automations page. */
export function createAutomationRunWriter(
  store: Pick<
    Store,
    | 'createAutomationRun'
    | 'listAutomationRuns'
    | 'recordMissedAutomationOccurrences'
    | 'moveAutomationRunChat'
    | 'updateAutomationRun'
    | 'recordRepeatedAutomationSkip'
    | 'foldAutomationEvent'
    | 'advanceAutomationNextRun'
    | 'automationChangeSelector'
    | 'flushPendingOrThrowAsync'
  >,
  publish: PublishAutomationsChanged | null
): CancellableRunWriter {
  const cancelCompletions = new Map<string, () => void>()
  // Scope to the run’s host; missing records fall back to an authority-wide event.
  const announce = (automationId: string, reason: 'run' | 'usage'): void => {
    if (!publish) {
      return
    }
    const selector = store.automationChangeSelector(automationId)
    publish({ reason, ...(selector ? { selector } : {}) })
  }
  const folded = async (
    automationId: string,
    run: AutomationRun | null
  ): Promise<AutomationRun | null> => {
    if (!run || (automationRunResultIgnored(run) && !isAutomationRunUnflushed(run))) {
      return run
    }
    markAutomationRunUnflushed(run)
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
    if (clearAutomationRunUnflushed(run)) {
      announce(automationId, 'run')
    }
    return run
  }
  const commitRun: AutomationRunWriter['commitRun'] = async (result, onAccepted) => {
    const run = store.updateAutomationRun(result)
    // Skip flushing only when an ignored result's run state is already durable on disk.
    const ignored = automationRunResultIgnored(run)
    if (ignored && !isAutomationRunUnflushed(run)) {
      return { run, committed: false }
    }
    markAutomationRunUnflushed(run)
    // A bot can finish and post while the accepted cancellation is still flushing.
    if (!ignored && result.cancel) {
      cancelCompletions.get(run.id)?.()
      cancelCompletions.delete(run.id)
    }
    // A retry can flush this run without the original result. Deliver its notice when accepted.
    if (!ignored && onAccepted) {
      try {
        onAccepted(run)
      } catch (error) {
        console.warn('[automations] failed to notify about accepted run:', error)
      }
    }
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
    const committed = clearAutomationRunUnflushed(run)
    if (committed) {
      announce(run.automationId, result.usage ? 'usage' : 'run')
    }
    return { run, committed }
  }
  return {
    recoverMissed: async (automation, before) => {
      const recovering =
        store.listAutomationRuns(automation.id).some(isRecoveringAutomationRun) ||
        automationRecoveryQueue(automation).some(isPendingAutomationRecovery)
      const complete = store.recordMissedAutomationOccurrences(automation, before)
      await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
      if (automation.nextRunAt < before || recovering) {
        announce(automation.id, 'run')
      }
      return complete
    },
    trackCompletion: (runId, cancel) => {
      cancelCompletions.set(runId, cancel)
      return () => cancelCompletions.delete(runId)
    },
    advanceNextRun: async (id, now) => {
      const automation = store.advanceAutomationNextRun(id, now)
      await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
      return automation
    },
    createRun: async (
      automation,
      scheduledFor,
      trigger,
      event,
      id,
      startedBy
    ): Promise<AutomationRun> => {
      const run = store.createAutomationRun(automation, scheduledFor, trigger, event, id, startedBy)
      await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
      announce(automation.id, 'run')
      return run
    },
    updateRun: async (result: AutomationDispatchResult): Promise<AutomationRun> =>
      (await commitRun(result)).run,
    moveChat: async ({ automationId, runId }, from, to) => {
      await folded(automationId, store.moveAutomationRunChat(runId, from, to))
    },
    commitRun,
    repeatSkip: (automationId, error, scheduledFor, event) =>
      folded(
        automationId,
        store.recordRepeatedAutomationSkip(automationId, error, scheduledFor, event)
      ),
    foldEvent: (automationId, event) =>
      folded(automationId, store.foldAutomationEvent(automationId, event))
  }
}
