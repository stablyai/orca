import type { Store } from '../../persistence/loading-store/store'
import {
  automationRunResultIgnored,
  clearAutomationRunUnflushed,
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

type PendingFinishNotice = AutomationRunFinishedNotice & { requiredGeneration: number }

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
  const pendingNotices = new Set<PendingFinishNotice>()
  const inFlightFlushRuns = new Map<AutomationRun, number>()
  let stopRecovery: (() => void) | null = null
  // Scope to the run’s host; missing records fall back to an authority-wide event.
  const announce = (automationId: string, reason: 'run' | 'usage'): void => {
    if (!publish) {
      return
    }
    const selector = store.automationChangeSelector(automationId)
    publish({ reason, ...(selector ? { selector } : {}) })
  }
  const settleRecoveredRun = (
    run: AutomationRun,
    skipAnnounceAutomationId: string | null = null
  ): void => {
    if ((inFlightFlushRuns.get(run) ?? 0) === 0 && clearAutomationRunUnflushed(run)) {
      if (run.automationId !== skipAnnounceAutomationId) {
        announce(run.automationId, 'run')
      }
    }
  }
  const deliverNotice = (notice: PendingFinishNotice): void => {
    if (!pendingNotices.delete(notice) || !onRunFinished) {
      return
    }
    try {
      onRunFinished({
        run: notice.run,
        finishedAt: notice.finishedAt,
        scheduledFor: notice.scheduledFor
      })
    } catch (error) {
      console.warn('[automations] failed to notify about finished run:', error)
    }
  }
  function syncRecoverySubscription(): void {
    if (pendingNotices.size === 0) {
      stopRecovery?.()
      stopRecovery = null
      return
    }
    if (!stopRecovery && onRunFinished && store.onDurableWrite) {
      stopRecovery = store.onDurableWrite(drainRecovered)
    }
  }
  function drainRecovered(durableGeneration: number): void {
    for (const notice of Array.from(pendingNotices)) {
      if (durableGeneration >= notice.requiredGeneration) {
        settleRecoveredRun(notice.run)
        deliverNotice(notice)
      }
    }
    syncRecoverySubscription()
  }
  const captureFinishedNotice = (
    run: AutomationRun,
    beforeGen: number,
    beforeDurable: number
  ): PendingFinishNotice | null => {
    const finished = takeAutomationRunFinished(run)
    if (!finished || !onRunFinished) {
      return null
    }
    const requiredGeneration = store.getWriteGeneration
      ? (() => {
          const afterGen = store.getWriteGeneration()
          return afterGen > beforeGen ? afterGen : Math.max(afterGen, beforeDurable) + 1
        })()
      : 0
    return { run, ...finished, requiredGeneration }
  }
  const queueForRecovery = (notice: PendingFinishNotice | null): void => {
    if (!notice) {
      return
    }
    pendingNotices.add(notice)
    if (
      store.getWriteGeneration &&
      store.getDurableWriteGeneration &&
      store.getDurableWriteGeneration() >= notice.requiredGeneration
    ) {
      drainRecovered(store.getDurableWriteGeneration())
      return
    }
    syncRecoverySubscription()
  }
  const flushRun = async (
    run: AutomationRun,
    notice: PendingFinishNotice | null
  ): Promise<void> => {
    inFlightFlushRuns.set(run, (inFlightFlushRuns.get(run) ?? 0) + 1)
    try {
      await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
    } catch (error) {
      const remaining = (inFlightFlushRuns.get(run) ?? 1) - 1
      if (remaining <= 0) {
        inFlightFlushRuns.delete(run)
      } else {
        inFlightFlushRuns.set(run, remaining)
      }
      queueForRecovery(notice)
      throw error
    }
    const remaining = (inFlightFlushRuns.get(run) ?? 1) - 1
    if (remaining <= 0) {
      inFlightFlushRuns.delete(run)
    } else {
      inFlightFlushRuns.set(run, remaining)
    }
  }
  const deliverOnFlushSuccess = (
    notice: PendingFinishNotice | null,
    flushedGeneration: number,
    announcedAutomationId: string | null
  ): void => {
    for (const pending of Array.from(pendingNotices)) {
      if (pending.requiredGeneration <= flushedGeneration) {
        settleRecoveredRun(pending.run, announcedAutomationId)
        deliverNotice(pending)
      }
    }
    if (notice) {
      pendingNotices.add(notice)
      deliverNotice(notice)
    }
    syncRecoverySubscription()
  }
  const folded = async (
    automationId: string,
    mutate: () => AutomationRun | null
  ): Promise<AutomationRun | null> => {
    const beforeGen = store.getWriteGeneration?.() ?? 0
    const beforeDurable = store.getDurableWriteGeneration?.() ?? -1
    const run = mutate()
    const notice = run ? captureFinishedNotice(run, beforeGen, beforeDurable) : null
    const afterGen = store.getWriteGeneration?.() ?? 0
    if (!run || (automationRunResultIgnored(run) && !isAutomationRunUnflushed(run))) {
      return run
    }
    markAutomationRunUnflushed(run)
    await flushRun(run, notice)
    const flushedGeneration = store.getDurableWriteGeneration?.() ?? afterGen
    const announced = clearAutomationRunUnflushed(run)
    if (announced) {
      announce(automationId, 'run')
    }
    deliverOnFlushSuccess(notice, flushedGeneration, announced ? automationId : null)
    return run
  }
  const commitRun: AutomationRunWriter['commitRun'] = async (result, onAccepted) => {
    const beforeGen = store.getWriteGeneration?.() ?? 0
    const beforeDurable = store.getDurableWriteGeneration?.() ?? -1
    const run = store.updateAutomationRun(result)
    const notice = captureFinishedNotice(run, beforeGen, beforeDurable)
    const afterGen = store.getWriteGeneration?.() ?? 0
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
    await flushRun(run, notice)
    const flushedGeneration = store.getDurableWriteGeneration?.() ?? afterGen
    const committed = clearAutomationRunUnflushed(run)
    if (committed) {
      announce(run.automationId, result.usage ? 'usage' : 'run')
    }
    deliverOnFlushSuccess(notice, flushedGeneration, committed ? run.automationId : null)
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
      folded(automationId, () =>
        store.recordRepeatedAutomationSkip(automationId, error, scheduledFor, event)
      ),
    foldEvent: (automationId, event) =>
      folded(automationId, () => store.foldAutomationEvent(automationId, event))
  }
}
