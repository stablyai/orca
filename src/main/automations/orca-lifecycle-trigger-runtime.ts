// Local Orca lifecycle triggers: listens to committed bot item status transitions and orchestration
// worker settlements, matching enabled automations without requiring Orca Cloud or connectors.
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import { isOrcaTrigger } from '../../shared/automation-orca-triggers'
import type { Bot } from '../../shared/bot-types'
import type { Store } from '../persistence/loading-store/store'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { AutomationService } from './automation-service'
import {
  matchOrcaItemAutomations,
  matchOrcaWorkerAutomations,
  type OrcaItemStatusTransition,
  type OrcaWorkerSettlement
} from './orca-lifecycle-trigger-match'
import {
  readUnseenItemTransitions,
  readUnseenWorkerSettlement,
  type LifecycleItemsStore
} from './orca-lifecycle-trigger-read'

export type OrcaLifecycleTriggerWatcherDeps = {
  automations: () => readonly Automation[]
  bots: () => readonly Bot[]
  itemsStore: () => LifecycleItemsStore | null | Promise<LifecycleItemsStore | null>
  chatTitle: (chatId: string) => string | null
  orchestrationDb: () => OrchestrationDb | null
  runForEvent: (automationId: string, event: AutomationRunEvent) => Promise<unknown>
  now?: () => number
  warn?: (message: string, error: unknown) => void
}

export class OrcaLifecycleTriggerWatcher {
  private readonly pendingItemUids = new Set<string>()
  private readonly pendingDispatchIds = new Set<string>()
  private readonly itemEventCursors = new Map<string, number>()
  private readonly seenItemEventIds = new Set<number>()
  private readonly seenWorkerSettlements = new Set<string>()
  private itemFlushQueued = false
  private dispatchFlushQueued = false
  private itemChain: Promise<void> = Promise.resolve()
  private dispatchChain: Promise<void> = Promise.resolve()
  private disposed = false

  constructor(private readonly deps: OrcaLifecycleTriggerWatcherDeps) {}

  notifyItemsChanged(uids: readonly string[]): void {
    if (this.disposed || uids.length === 0 || !this.hasEnabledItemTrigger()) {
      return
    }
    for (const uid of uids) {
      this.pendingItemUids.add(uid)
    }
    if (!this.itemFlushQueued) {
      this.itemFlushQueued = true
      queueMicrotask(() => {
        this.itemFlushQueued = false
        if (this.disposed) {
          this.pendingItemUids.clear()
          return
        }
        const batch = [...this.pendingItemUids]
        this.pendingItemUids.clear()
        this.itemChain = this.itemChain
          .then(() => this.flushItems(batch))
          .catch((error: unknown) => this.warn('item lifecycle flush failed', error))
      })
    }
  }

  notifyDispatchesChanged(dispatchIds: readonly string[]): void {
    if (this.disposed || dispatchIds.length === 0 || !this.hasEnabledWorkerTrigger()) {
      return
    }
    for (const id of dispatchIds) {
      this.pendingDispatchIds.add(id)
    }
    if (!this.dispatchFlushQueued) {
      this.dispatchFlushQueued = true
      queueMicrotask(() => {
        this.dispatchFlushQueued = false
        if (this.disposed) {
          this.pendingDispatchIds.clear()
          return
        }
        const batch = [...this.pendingDispatchIds]
        this.pendingDispatchIds.clear()
        this.dispatchChain = this.dispatchChain
          .then(() => this.flushDispatches(batch))
          .catch((error: unknown) => this.warn('worker lifecycle flush failed', error))
      })
    }
  }

  /** Waits for in-flight flushes; useful in tests. */
  async drain(): Promise<void> {
    await Promise.resolve()
    await Promise.all([this.itemChain, this.dispatchChain])
  }

  dispose(): void {
    this.disposed = true
    this.pendingItemUids.clear()
    this.pendingDispatchIds.clear()
  }

  private enabledItemAutomations(): Automation[] {
    return this.deps
      .automations()
      .filter(
        (automation) =>
          automation.enabled &&
          Boolean(automation.bot) &&
          (automation.on ?? []).some(
            (trigger) => isOrcaTrigger(trigger) && trigger.event !== 'worker_settled'
          )
      )
  }

  private enabledWorkerAutomations(): Automation[] {
    return this.deps
      .automations()
      .filter(
        (automation) =>
          automation.enabled &&
          Boolean(automation.bot) &&
          (automation.on ?? []).some(
            (trigger) => isOrcaTrigger(trigger) && trigger.event === 'worker_settled'
          )
      )
  }

  private hasEnabledItemTrigger(): boolean {
    return this.enabledItemAutomations().length > 0
  }

  private hasEnabledWorkerTrigger(): boolean {
    return this.enabledWorkerAutomations().length > 0
  }

  private async flushItems(uids: readonly string[]): Promise<void> {
    if (this.disposed || uids.length === 0) {
      return
    }
    const itemAutomations = this.enabledItemAutomations()
    if (itemAutomations.length === 0) {
      return
    }
    const store = await this.deps.itemsStore()
    if (!store) {
      return
    }
    const earliestCreatedAt = Math.min(...itemAutomations.map((entry) => entry.createdAt))
    const botsById = new Map(this.deps.bots().map((bot) => [bot.id, bot]))

    for (const uid of uids) {
      if (this.disposed) {
        return
      }
      let transitions: OrcaItemStatusTransition[]
      try {
        transitions = await readUnseenItemTransitions({
          store,
          uid,
          botsById,
          chatTitle: this.deps.chatTitle,
          earliestCreatedAt,
          seenEventIds: this.seenItemEventIds,
          itemCursors: this.itemEventCursors
        })
      } catch (error) {
        this.warn(`reading item lifecycle events for ${uid} failed`, error)
        if (!this.disposed) {
          this.pendingItemUids.add(uid)
        }
        continue
      }
      for (const transition of transitions) {
        const matches = matchOrcaItemAutomations(itemAutomations, transition)
        for (const match of matches) {
          if (this.disposed) {
            return
          }
          await this.dispatchEvent(match.automationId, match.event)
        }
      }
    }
  }

  private async flushDispatches(dispatchIds: readonly string[]): Promise<void> {
    if (this.disposed || dispatchIds.length === 0) {
      return
    }
    const workerAutomations = this.enabledWorkerAutomations()
    if (workerAutomations.length === 0) {
      return
    }
    const db = this.deps.orchestrationDb()
    if (!db) {
      return
    }
    const earliestCreatedAt = Math.min(...workerAutomations.map((entry) => entry.createdAt))
    const bots = this.deps.bots()
    const now = this.deps.now ?? Date.now

    for (const dispatchId of dispatchIds) {
      if (this.disposed) {
        return
      }
      let settlement: OrcaWorkerSettlement | null
      try {
        settlement = await readUnseenWorkerSettlement({
          db,
          dispatchId,
          bots,
          itemsStore: this.deps.itemsStore,
          earliestCreatedAt,
          seenSettlements: this.seenWorkerSettlements,
          now
        })
      } catch (error) {
        this.warn(`reading worker settlement for ${dispatchId} failed`, error)
        if (!this.disposed) {
          this.pendingDispatchIds.add(dispatchId)
        }
        continue
      }
      if (!settlement) {
        continue
      }
      const matches = matchOrcaWorkerAutomations(workerAutomations, settlement)
      for (const match of matches) {
        if (this.disposed) {
          return
        }
        await this.dispatchEvent(match.automationId, match.event)
      }
    }
  }

  private async dispatchEvent(automationId: string, event: AutomationRunEvent): Promise<void> {
    try {
      await this.deps.runForEvent(automationId, event)
    } catch (error) {
      this.warn(`runAutomationForEvent(${automationId}) failed`, error)
    }
  }

  private warn(message: string, error: unknown): void {
    if (this.deps.warn) {
      this.deps.warn(message, error)
    } else {
      console.warn(`[automations] orca lifecycle trigger: ${message}`, error)
    }
  }
}

export function bindOrcaLifecycleTriggersToAutomations(
  service: Pick<AutomationService, 'stop'>,
  store: Pick<Store, 'listAutomations' | 'getBots'>,
  runtime: Pick<
    OrcaRuntimeService,
    'runAutomationForEvent' | 'botItems' | 'onBotDispatchChanged' | 'getOrchestrationDb'
  >
): void {
  const watcher = new OrcaLifecycleTriggerWatcher({
    automations: () => store.listAutomations(),
    bots: () => store.getBots(),
    itemsStore: () => runtime.botItems.existingStore(false),
    chatTitle: (chatId) => runtime.botItems.chatTitleOf(chatId),
    orchestrationDb: () => {
      try {
        return runtime.getOrchestrationDb()
      } catch {
        return null
      }
    },
    runForEvent: (automationId, event) => runtime.runAutomationForEvent(automationId, event)
  })
  const unsubItems = runtime.botItems.onItemsChanged((uids) => watcher.notifyItemsChanged(uids))
  const unsubDispatches = runtime.onBotDispatchChanged((dispatchIds) =>
    watcher.notifyDispatchesChanged(dispatchIds)
  )
  const stop = service.stop.bind(service)
  service.stop = () => {
    unsubItems()
    unsubDispatches()
    watcher.dispose()
    stop()
  }
}
