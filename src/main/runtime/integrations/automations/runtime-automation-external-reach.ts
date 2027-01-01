// Tracks pending external-automation reach transitions (gains & losses) across store flushes and retries.
import type { Automation } from '#shared/automations/automation-definition'
import { botHasExternalAutomations } from '#shared/bots/permissions/bot-external-reach-policy'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeAutomationBatchUpdate } from './runtime-automation-batch-update'

type ExternalReachCallbacks = {
  onPending: (botId: string, pending: boolean) => void
  onChanged: (botId: string, transition: 'gained' | 'lost') => Promise<void> | void
}

export class RuntimeAutomationExternalReachTracker {
  private readonly unreconciledGains = new Set<string>()
  private readonly unreconciledLosses = new Set<string>()

  constructor(private readonly callbacks: () => ExternalReachCallbacks) {}

  hadReconciled(botId: string, automations: readonly Automation[]): boolean {
    if (this.unreconciledLosses.has(botId)) {
      return true
    }
    if (this.unreconciledGains.has(botId)) {
      return false
    }
    return botHasExternalAutomations(botId, automations)
  }

  hasAnyUnreconciled(hadExternalByBot: ReadonlyMap<string, boolean>): boolean {
    for (const botId of hadExternalByBot.keys()) {
      if (this.unreconciledGains.has(botId) || this.unreconciledLosses.has(botId)) {
        return true
      }
    }
    return false
  }

  beginGain(botId: string): void {
    this.unreconciledLosses.delete(botId)
    this.unreconciledGains.add(botId)
    this.callbacks().onPending(botId, true)
  }

  clearGain(botId: string): void {
    this.unreconciledGains.delete(botId)
    this.callbacks().onPending(botId, false)
  }

  clearLoss(botId: string): void {
    this.unreconciledLosses.delete(botId)
  }

  private markLossPending(botId: string): void {
    this.clearGain(botId)
    this.unreconciledLosses.add(botId)
  }

  snapshotForBatch(
    store: RuntimeStore | null,
    entries: readonly RuntimeAutomationBatchUpdate[]
  ): Map<string, boolean> {
    const hadExternalByBot = new Map<string, boolean>()
    if (!store || entries.length === 0) {
      return hadExternalByBot
    }
    const ids = new Set(entries.map((entry) => entry.id))
    const automations = store.listAutomations()
    for (const automation of automations) {
      const botId = automation.bot?.botId
      if (botId && ids.has(automation.id) && !hadExternalByBot.has(botId)) {
        hadExternalByBot.set(botId, this.hadReconciled(botId, automations))
      }
    }
    return hadExternalByBot
  }

  recordFailedMutations(
    store: RuntimeStore | null,
    hadExternalByBot: ReadonlyMap<string, boolean>
  ): void {
    if (!store) {
      return
    }
    const current = store.listAutomations()
    for (const [botId, hadBefore] of hadExternalByBot) {
      const hasAfter = botHasExternalAutomations(botId, current)
      if (!hasAfter) {
        this.clearGain(botId)
        if (hadBefore) {
          this.markLossPending(botId)
        }
      } else {
        this.clearLoss(botId)
      }
    }
  }

  clearUnreconciledGainsIfAbsent(
    store: RuntimeStore | null,
    hadExternalByBot: ReadonlyMap<string, boolean>
  ): void {
    if (!store) {
      return
    }
    const current = store.listAutomations()
    for (const [botId, hadBefore] of hadExternalByBot) {
      if (!hadBefore && !botHasExternalAutomations(botId, current)) {
        this.clearGain(botId)
      }
    }
  }

  async notifyCreated(
    store: RuntimeStore,
    botId: string,
    hadExternalBefore: boolean
  ): Promise<void> {
    if (!botHasExternalAutomations(botId, store.listAutomations())) {
      return
    }
    this.clearLoss(botId)
    if (!hadExternalBefore || this.unreconciledGains.has(botId)) {
      await this.callbacks().onChanged(botId, 'gained')
      this.clearGain(botId)
    }
  }

  async notifyChanges(
    store: RuntimeStore,
    hadExternalByBot: ReadonlyMap<string, boolean>
  ): Promise<void> {
    if (hadExternalByBot.size === 0) {
      return
    }
    const automations = store.listAutomations()
    for (const [botId, hadBefore] of hadExternalByBot) {
      const hasAfter = botHasExternalAutomations(botId, automations)
      if ((!hadBefore || this.unreconciledGains.has(botId)) && hasAfter) {
        this.clearLoss(botId)
        await this.callbacks().onChanged(botId, 'gained')
        this.clearGain(botId)
      } else if (!hasAfter) {
        this.clearGain(botId)
        if (hadBefore || this.unreconciledLosses.has(botId)) {
          this.unreconciledLosses.add(botId)
          await this.callbacks().onChanged(botId, 'lost')
          this.clearLoss(botId)
        }
      } else {
        this.clearLoss(botId)
      }
    }
  }

  async reconcileRemoved(
    store: RuntimeStore | null,
    botId: string | undefined,
    hadExternal: boolean,
    swallowNotifyError: boolean
  ): Promise<void> {
    if (!botId || !store || botHasExternalAutomations(botId, store.listAutomations())) {
      return
    }
    this.clearGain(botId)
    if (!hadExternal && !this.unreconciledLosses.has(botId)) {
      return
    }
    this.unreconciledLosses.add(botId)
    try {
      await this.callbacks().onChanged(botId, 'lost')
      this.clearLoss(botId)
    } catch (error) {
      if (!swallowNotifyError) {
        throw error
      }
    }
  }
}
