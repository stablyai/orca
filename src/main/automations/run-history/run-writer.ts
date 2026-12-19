import type { Store } from '../../persistence/loading-store/store'
import {
  automationRunResultIgnored,
  clearAutomationRunUnflushed,
  hasAutomationRunFinished,
  isAutomationRunUnflushed,
  markAutomationRunUnflushed,
  takeAutomationRunFinished
} from '../../persistence/scheduling-automations/automation-run-ignored-results'
import type { PublishAutomationsChanged } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import type {
  AutomationDispatchResult,
  AutomationRun
} from '../../../shared/automations/history/automation-run'

type DurableWrite<T extends (...args: never[]) => unknown> = (
  ...args: Parameters<T>
) => Promise<ReturnType<T>>

export type OnRunAccepted = (run: AutomationRun) => void

export type AutomationRunFinishedNotice = {
  run: AutomationRun
  finishedAt: number
  scheduledFor: number
}

export type OnAutomationRunFinished = (event: AutomationRunFinishedNotice) => void

export type AutomationRunWriter = {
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

/** Publish after durable writes so clients observe progress without an open Automations page. */
export function createAutomationRunWriter(
  store: Pick<
    Store,
    | 'createAutomationRun'
    | 'updateAutomationRun'
    | 'recordRepeatedAutomationSkip'
    | 'foldAutomationEvent'
    | 'advanceAutomationNextRun'
    | 'automationChangeSelector'
    | 'flushPendingOrThrowAsync'
  > &
    Partial<Pick<Store, 'onDurableWrite' | 'getWriteGeneration' | 'getDurableWriteGeneration'>>,
  publish: PublishAutomationsChanged | null,
  onRunFinished: OnAutomationRunFinished | null = null
): AutomationRunWriter {
  const pendingRecovery = new Map<string, { run: AutomationRun; requiredGeneration: number }>()
  let stopRecovery: (() => void) | null = null
  // Scope to the run’s host; missing records fall back to an authority-wide event.
  const announce = (automationId: string, reason: 'run' | 'usage'): void => {
    if (!publish) {
      return
    }
    const selector = store.automationChangeSelector(automationId)
    publish({ reason, ...(selector ? { selector } : {}) })
  }
  const notifyFinished = (run: AutomationRun): void => {
    const finished = takeAutomationRunFinished(run)
    if (!finished || !onRunFinished) {
      return
    }
    try {
      onRunFinished({ run, ...finished })
    } catch (error) {
      console.warn('[automations] failed to notify about finished run:', error)
    }
  }
  function syncRecoverySubscription(): void {
    if (pendingRecovery.size === 0) {
      stopRecovery?.()
      stopRecovery = null
      return
    }
    if (!stopRecovery && onRunFinished && store.onDurableWrite) {
      stopRecovery = store.onDurableWrite(drainRecovered)
    }
  }
  function drainRecovered(durableGeneration: number): void {
    for (const [runId, entry] of Array.from(pendingRecovery)) {
      if (durableGeneration < entry.requiredGeneration) {
        continue
      }
      pendingRecovery.delete(runId)
      clearAutomationRunUnflushed(entry.run)
      announce(entry.run.automationId, 'run')
      notifyFinished(entry.run)
    }
    syncRecoverySubscription()
  }
  const recordPendingRecovery = (run: AutomationRun, requiredGeneration: number): void => {
    if (!onRunFinished || !hasAutomationRunFinished(run)) {
      return
    }
    pendingRecovery.set(run.id, { run, requiredGeneration })
    if (
      store.getDurableWriteGeneration &&
      store.getDurableWriteGeneration() >= requiredGeneration
    ) {
      drainRecovered(store.getDurableWriteGeneration())
      return
    }
    syncRecoverySubscription()
  }
  const folded = async (
    automationId: string,
    run: AutomationRun | null
  ): Promise<AutomationRun | null> => {
    if (!run || (automationRunResultIgnored(run) && !isAutomationRunUnflushed(run))) {
      return run
    }
    const requiredGeneration = store.getWriteGeneration?.() ?? 0
    markAutomationRunUnflushed(run)
    pendingRecovery.delete(run.id)
    syncRecoverySubscription()
    try {
      await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
    } catch (error) {
      recordPendingRecovery(run, requiredGeneration)
      throw error
    }
    if (clearAutomationRunUnflushed(run)) {
      announce(automationId, 'run')
      notifyFinished(run)
    }
    return run
  }
  const commitRun: AutomationRunWriter['commitRun'] = async (result, onAccepted) => {
    const run = store.updateAutomationRun(result)
    const requiredGeneration = store.getWriteGeneration?.() ?? 0
    // Skip flushing only when an ignored result's run state is already durable on disk.
    const ignored = automationRunResultIgnored(run)
    if (ignored && !isAutomationRunUnflushed(run)) {
      return { run, committed: false }
    }
    markAutomationRunUnflushed(run)
    // A retry can flush this run without the original result. Deliver its notice when accepted.
    if (!ignored && onAccepted) {
      try {
        onAccepted(run)
      } catch (error) {
        console.warn('[automations] failed to notify about accepted run:', error)
      }
    }
    pendingRecovery.delete(run.id)
    syncRecoverySubscription()
    try {
      await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
    } catch (error) {
      recordPendingRecovery(run, requiredGeneration)
      throw error
    }
    const committed = clearAutomationRunUnflushed(run)
    if (committed) {
      announce(run.automationId, result.usage ? 'usage' : 'run')
      notifyFinished(run)
    }
    return { run, committed }
  }
  return {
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
