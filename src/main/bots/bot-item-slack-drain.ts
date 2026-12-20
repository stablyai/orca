// Durable host-side drain coordinator for item_slack_intents: per-item serialization, bounded
// parallelism, startup recovery, unlink retirement, and clean cancellation on profile/account switch.
import type { ConnectorItemAskTerminalReason } from '../../shared/connector-item-ask-contract'
import { CONNECTOR_ITEM_ASK_CARD_FEATURE } from '../../shared/connector-cloud-features'
import { BOT_ITEM_QUESTION_ORIGIN_CARD_ENABLED } from './bot-item-question-origin-card'
import {
  cycleKey,
  nextRetryAt,
  reconcileUnlinkedOpenIntents,
  unrefTimer,
  type BotItemSlackDrainDeps,
  type DrainPassCtx,
  type DrainRuntime,
  type SlackDrainUnlinkedBinding,
  type TimerHandle
} from './bot-item-slack-drain-confirm'
import {
  refreshOpenIntents,
  SLACK_ITEM_ASK_REFRESH_INTERVAL_MS,
  SlackCardRefreshTimer
} from './bot-item-slack-drain-refresh'
import type { SlackIntentRetireTarget } from './bot-item-slack-drain-sql'
import { drainDirtyPages } from './bot-item-slack-drain-step'

export type {
  BotItemSlackDrainDeps,
  SlackDrainLiveLink,
  SlackDrainUnlinkedBinding
} from './bot-item-slack-drain-confirm'
export { SLACK_ITEM_ASK_REFRESH_INTERVAL_MS }

export class BotItemSlackDrain {
  private disposed = false
  private epoch = 0
  private abort = new AbortController()
  private loop: Promise<void> | null = null
  private rerun = false
  private refreshNeeded = false
  private refreshing = false
  private readonly active = new Set<string>()
  private backoff: { timer: TimerHandle; at: number } | null = null
  private readonly refreshTimer: SlackCardRefreshTimer
  private readonly rt: DrainRuntime

  constructor(private readonly deps: BotItemSlackDrainDeps) {
    this.rt = {
      deps,
      now: deps.now ?? Date.now,
      setTimer: deps.setTimer ?? unrefTimer,
      warn: deps.warn ?? ((e) => console.warn('[bots] slack-drain', e)),
      stale: (ep, sig) => this.disposed || ep !== this.epoch || sig.aborted,
      signal: () => this.abort.signal,
      requestRerun: () => void (this.rerun = true),
      retries: new Map(),
      receipts: new Map(),
      noted: new Set(),
      deferred: new Set(),
      settleGen: 0,
      confirmTimers: new Map(),
      confirmGen: new Map()
    }
    this.refreshTimer = new SlackCardRefreshTimer(this.rt)
  }

  receiptOf = (uid: string, cycle: number) => this.rt.receipts.get(cycleKey(uid, cycle))
  resetForSwitch = () => this.stopEpoch('switch', false)
  dispose = () => this.stopEpoch('disposed', true)
  onHello = () => {
    if (!this.disposed) {
      this.rt.retries.clear()
      this.rt.deferred.clear()
      this.rt.settleGen += 1
      this.backoff?.timer.cancel()
      this.backoff = null
      this.scheduleRefreshTimer()
      if (!this.refreshing) {
        this.refreshNeeded = true
      }
      this.nudge()
    }
  }

  refreshOpenCards = (): Promise<void> => {
    if (this.disposed) {
      return Promise.resolve()
    }
    if (!this.refreshing) {
      this.refreshNeeded = true
      this.startLoop()
    }
    return this.loop ?? Promise.resolve()
  }

  onConversationSettled(externalId?: string): void {
    if (this.disposed) {
      return
    }
    this.rt.settleGen += 1
    if (this.rt.deferred.size === 0) {
      return
    }
    if (externalId === undefined) {
      this.rt.deferred.clear()
    } else if (!this.rt.deferred.delete(externalId)) {
      return
    }
    this.nudge()
  }

  nudge(): void {
    if (!this.disposed) {
      this.rerun = true
      this.startLoop()
    }
  }

  private startLoop(): void {
    this.loop ??= (async () => {
      while ((this.refreshNeeded || this.rerun) && !this.disposed) {
        if (this.refreshNeeded) {
          this.refreshNeeded = false
          const ep = this.epoch
          this.refreshing = true
          try {
            await this.guarded((e, sig) => this.refreshPass(e, sig))
          } finally {
            if (this.epoch === ep) {
              this.refreshing = false
            }
          }
        }
        if (this.rerun && !this.disposed) {
          this.rerun = false
          await this.guarded((ep, sig) => this.drainPass(ep, sig))
        }
      }
    })().finally(() => {
      this.loop = null
      if ((this.refreshNeeded || this.rerun) && !this.disposed) {
        this.startLoop()
      }
    })
  }

  startRecovery = (): Promise<void> =>
    this.guarded(async (epoch, signal) => {
      const store = await this.deps.existingStore()
      if (!store || this.rt.stale(epoch, signal)) {
        return
      }
      await store.reconcileSlackIntents(this.rt.now())
      if (this.rt.stale(epoch, signal)) {
        return
      }
      if (!this.isEnabled()) {
        const hostId = await this.deps.hostId()
        if (hostId && !this.rt.stale(epoch, signal)) {
          await store.retireSlackIntents({ hostId, all: true }, 'continue_in_orca', this.rt.now())
        }
      } else {
        await reconcileUnlinkedOpenIntents({ rt: this.rt, store, epoch, signal })
      }
      if (!this.rt.stale(epoch, signal)) {
        this.nudge()
      }
    })

  private isEnabled(): boolean {
    return this.deps.enabled ? this.deps.enabled() : BOT_ITEM_QUESTION_ORIGIN_CARD_ENABLED
  }

  private canRefresh(requireHello: boolean): boolean {
    return (
      Boolean(this.deps.accountId()) &&
      this.deps.cloudFeatures()?.has(CONNECTOR_ITEM_ASK_CARD_FEATURE) === true &&
      (!requireHello || (this.deps.hasActiveHello ? this.deps.hasActiveHello() : true)) &&
      this.isEnabled()
    )
  }

  private scheduleRefreshTimer(): void {
    const ep = this.epoch
    this.refreshTimer.schedule(
      ep,
      () => !this.disposed && this.epoch === ep && this.canRefresh(false),
      () => !this.disposed && this.epoch === ep && this.canRefresh(true),
      () => this.refreshOpenCards()
    )
  }

  private retireAndNudge(
    buildTarget: (hostId: string) => SlackIntentRetireTarget,
    reason: ConnectorItemAskTerminalReason
  ): Promise<void> {
    return this.guarded(async (epoch, signal) => {
      const [hostId, store] = await Promise.all([this.deps.hostId(), this.deps.existingStore()])
      if (!hostId || !store || this.rt.stale(epoch, signal)) {
        return
      }
      if (
        (await store.retireSlackIntents(buildTarget(hostId), reason, this.rt.now())) > 0 &&
        !this.rt.stale(epoch, signal)
      ) {
        this.nudge()
      }
    })
  }

  onUnlinked = (b: SlackDrainUnlinkedBinding): Promise<void> =>
    b.source !== 'slack'
      ? Promise.resolve()
      : this.retireAndNudge(
          (hostId) => ({
            hostId,
            source: 'slack',
            externalId: b.externalId,
            ...(b.botId ? { botId: b.botId } : {})
          }),
          'moved_on'
        )

  /** Host opted out: retire all open intents for this host with `continue_in_orca` and flush now. */
  onDisabled = (): Promise<void> => {
    this.refreshTimer.cancel()
    return this.retireAndNudge((hostId) => ({ hostId, all: true }), 'continue_in_orca')
  }

  private async guarded(fn: (epoch: number, signal: AbortSignal) => Promise<void>): Promise<void> {
    if (this.disposed) {
      return
    }
    const [epoch, signal] = [this.epoch, this.abort.signal]
    try {
      await fn(epoch, signal)
    } catch (e) {
      if (!this.rt.stale(epoch, signal)) {
        this.rt.warn(e)
      }
    }
  }

  private stopEpoch(reason: string, permanent: boolean): void {
    if (this.disposed) {
      return
    }
    this.disposed = permanent
    this.epoch++
    this.abort.abort(reason)
    if (!permanent) {
      this.abort = new AbortController()
    }
    this.backoff?.timer.cancel()
    this.backoff = null
    this.refreshTimer.cancel()
    this.rt.confirmTimers.forEach((h) => h.cancel())
    ;[
      this.rt.confirmTimers,
      this.rt.confirmGen,
      this.rt.retries,
      this.rt.receipts,
      this.rt.noted,
      this.rt.deferred
    ].forEach((c) => c.clear())
    this.refreshNeeded = false
    this.refreshing = false
    this.rerun = false
  }

  private async refreshPass(epoch: number, signal: AbortSignal): Promise<void> {
    if (!this.canRefresh(false)) {
      return
    }
    const accountId = this.deps.accountId()
    if (!accountId) {
      return
    }
    const [store, hostId] = await Promise.all([this.deps.existingStore(), this.deps.hostId()])
    if (!store || !hostId || this.rt.stale(epoch, signal) || !this.canRefresh(true)) {
      return
    }
    await refreshOpenIntents({ rt: this.rt, store, accountId, epoch, signal }, hostId, (uid) =>
      this.active.has(uid)
    )
  }

  private async drainPass(epoch: number, signal: AbortSignal): Promise<void> {
    // Check cheap synchronous gates before hitting the filesystem or bots DB worker.
    const accountId = this.deps.accountId()
    if (!accountId || !this.deps.cloudFeatures()?.has(CONNECTOR_ITEM_ASK_CARD_FEATURE)) {
      return
    }
    const [store, hostId] = await Promise.all([this.deps.existingStore(), this.deps.hostId()])
    if (!store || !hostId || this.rt.stale(epoch, signal)) {
      return
    }
    const ctx: DrainPassCtx = { rt: this.rt, store, accountId, epoch, signal }
    const { seen, openExternalIds } = await drainDirtyPages(ctx, hostId, this.active)
    if (this.rt.stale(epoch, signal)) {
      return
    }
    if (!this.rerun) {
      for (const ext of this.rt.deferred) {
        if (!openExternalIds.has(ext)) {
          this.rt.deferred.delete(ext)
        }
      }
    }
    const next = nextRetryAt(this.rt, seen)
    if (!Number.isFinite(next) || (this.backoff && this.backoff.at > next)) {
      this.backoff?.timer.cancel()
      this.backoff = null
    }
    if (Number.isFinite(next) && !this.backoff) {
      this.backoff = {
        at: next,
        timer: this.rt.setTimer(
          () => ((this.backoff = null), this.nudge()),
          Math.max(1, next - this.rt.now())
        )
      }
    }
  }
}
