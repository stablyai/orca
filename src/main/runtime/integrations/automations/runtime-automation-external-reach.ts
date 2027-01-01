// Tracks pending external-automation reach transitions (gains & losses) across store flushes,
// sync failures, and concurrent replacements so a last-source loss always clears consent before a gain.
import type { Automation } from '#shared/automations/automation-definition'
import { botHasExternalAutomations } from '#shared/bots/permissions/bot-external-reach-policy'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeAutomationBatchUpdate } from './runtime-automation-batch-update'

type ExternalReachCallbacks = {
  onPending: (botId: string, pending: boolean) => void
  onChanged: (
    botId: string,
    transition: 'gained' | 'lost'
  ) => Promise<boolean | void> | boolean | void
}

export class RuntimeAutomationExternalReachTracker {
  private readonly unreconciledGains = new Set<string>()
  private readonly unreconciledLosses = new Set<string>()
  private readonly inFlightLosses = new Map<string, Promise<boolean>>()

  constructor(private readonly callbacks: () => ExternalReachCallbacks) {}

  /** True only when the bot currently has reconciled external automations with no pending loss or gain. */
  hadReconciled(botId: string, automations: readonly Automation[]): boolean {
    if (this.unreconciledLosses.has(botId) || this.unreconciledGains.has(botId)) {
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
    this.unreconciledGains.add(botId)
    this.callbacks().onPending(botId, true)
  }

  clearGain(botId: string): void {
    this.unreconciledGains.delete(botId)
    this.callbacks().onPending(botId, false)
  }

  noteInMemoryLosses(
    store: RuntimeStore | null,
    hadExternalByBot: ReadonlyMap<string, boolean>
  ): void {
    if (!store) {
      return
    }
    const current = store.listAutomations()
    for (const [botId, hadBefore] of hadExternalByBot) {
      if (hadBefore && !botHasExternalAutomations(botId, current)) {
        this.clearGain(botId)
        this.unreconciledLosses.add(botId)
      }
    }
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
      if (!botHasExternalAutomations(botId, current)) {
        this.clearGain(botId)
        if (hadBefore) {
          this.unreconciledLosses.add(botId)
        }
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

  private async invokeChanged(botId: string, transition: 'gained' | 'lost'): Promise<boolean> {
    const result = await this.callbacks().onChanged(botId, transition)
    return result !== false
  }

  /** Reconciles any pending last-source loss before a replacement gain can run; keeps loss pending on failure. */
  private async reconcilePendingLoss(botId: string): Promise<boolean> {
    this.unreconciledLosses.add(botId)
    const active = this.inFlightLosses.get(botId)
    if (active) {
      const ok = await active
      if (ok || !this.unreconciledLosses.has(botId)) {
        return ok
      }
    }
    const run = this.invokeChanged(botId, 'lost')
      .then((ok) => {
        if (ok) {
          this.unreconciledLosses.delete(botId)
        }
        return ok
      })
      .finally(() => {
        if (this.inFlightLosses.get(botId) === run) {
          this.inFlightLosses.delete(botId)
        }
      })
    this.inFlightLosses.set(botId, run)
    return await run
  }

  async notifyCreated(
    store: RuntimeStore,
    botId: string,
    hadExternalBefore: boolean
  ): Promise<void> {
    if (!botHasExternalAutomations(botId, store.listAutomations())) {
      return
    }
    if (this.unreconciledLosses.has(botId) && !(await this.reconcilePendingLoss(botId))) {
      return
    }
    if (
      (!hadExternalBefore || this.unreconciledGains.has(botId)) &&
      (await this.invokeChanged(botId, 'gained'))
    ) {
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
      if (hasAfter) {
        if (this.unreconciledLosses.has(botId) && !(await this.reconcilePendingLoss(botId))) {
          continue
        }
        if (
          (!hadBefore || this.unreconciledGains.has(botId)) &&
          (await this.invokeChanged(botId, 'gained'))
        ) {
          this.clearGain(botId)
        }
      } else {
        this.clearGain(botId)
        if (hadBefore || this.unreconciledLosses.has(botId)) {
          await this.reconcilePendingLoss(botId)
        }
      }
    }
  }

  async reconcileRemoved(
    store: RuntimeStore | null,
    botId: string | undefined,
    hadExternal: boolean,
    swallowNotifyError: boolean
  ): Promise<void> {
    if (!botId || !store) {
      return
    }
    const hasAfter = botHasExternalAutomations(botId, store.listAutomations())
    if (!hasAfter) {
      this.clearGain(botId)
    }
    if (!this.unreconciledLosses.has(botId) && (hasAfter || !hadExternal)) {
      return
    }
    try {
      await this.reconcilePendingLoss(botId)
    } catch (error) {
      if (!swallowNotifyError) {
        throw error
      }
    }
  }
}
