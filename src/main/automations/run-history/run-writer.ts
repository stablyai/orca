import type { Store } from '../../persistence/loading-store/store'
import {
  automationRunResultIgnored,
  clearAutomationRunUnflushed,
  isAutomationRunUnflushed,
  markAutomationRunUnflushed
} from '../../persistence/scheduling-automations/automation-run-ignored-results'
import type { PublishAutomationsChanged } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import type {
  AutomationDispatchResult,
  AutomationRun
} from '../../../shared/automations/history/automation-run'

type DurableWrite<T extends (...args: never[]) => unknown> = (
  ...args: Parameters<T>
) => Promise<ReturnType<T>>

export type AutomationRunWriter = {
  createRun: DurableWrite<Store['createAutomationRun']>
  updateRun: DurableWrite<Store['updateAutomationRun']>
  commitRun: (
    result: AutomationDispatchResult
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
    | 'listAutomationRuns'
    | 'updateAutomationRun'
    | 'recordRepeatedAutomationSkip'
    | 'foldAutomationEvent'
    | 'advanceAutomationNextRun'
    | 'automationChangeSelector'
    | 'flushPendingOrThrowAsync'
  >,
  publish: PublishAutomationsChanged | null
): AutomationRunWriter {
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
    if (run) {
      await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
      announce(automationId, 'run')
    }
    return run
  }
  const commitRun = async (
    result: AutomationDispatchResult
  ): Promise<{ run: AutomationRun; committed: boolean }> => {
    const run = store.updateAutomationRun(result)
    // Skip flushing only when an ignored result's run state is already durable on disk.
    if (automationRunResultIgnored(run) && !isAutomationRunUnflushed(run)) {
      return { run, committed: false }
    }
    markAutomationRunUnflushed(run)
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
    const committed = clearAutomationRunUnflushed(run)
    if (committed) {
      announce(run.automationId, result.usage ? 'usage' : 'run')
    }
    return { run, committed }
  }
  const persistCreation = async (
    run: AutomationRun,
    ownsClaim: boolean
  ): Promise<AutomationRun> => {
    try {
      await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
    } catch (error) {
      if (ownsClaim) {
        const current = store.listAutomationRuns(run.automationId).find((row) => row.id === run.id)
        if (current?.status === 'pending' && current.startedAt === null) {
          await commitRun({
            runId: run.id,
            expectedAutomationId: run.automationId,
            status: 'dispatch_failed',
            error: 'Orca could not save this run before launch.'
          }).catch((cleanupError: unknown) =>
            console.error('[automations] could not persist the failed run claim', cleanupError)
          )
        }
      }
      throw error
    }
    announce(run.automationId, 'run')
    return run
  }
  // Callers deduped onto a new pending claim must wait on its one launch acknowledgement.
  const pendingCreations = new Map<string, Promise<AutomationRun>>()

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
      options
    ): Promise<AutomationRun> => {
      const claim = { inserted: false }
      const run = store.createAutomationRun(automation, scheduledFor, trigger, event, {
        ...options,
        claim
      })
      const inFlight = pendingCreations.get(run.id)
      if (inFlight) {
        return await inFlight
      }
      const writing = persistCreation(run, claim.inserted)
      if (!claim.inserted) {
        return await writing
      }
      pendingCreations.set(run.id, writing)
      try {
        return await writing
      } finally {
        pendingCreations.delete(run.id)
      }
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
