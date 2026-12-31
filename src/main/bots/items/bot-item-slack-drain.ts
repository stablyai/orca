// Durable host-side drain coordinator for item_slack_intents: per-item serialization, bounded
// parallelism, startup recovery, unlink retirement, and clean cancellation on profile/account switch.
import {
  CONNECTOR_ITEM_ASK_CARD_FEATURE,
  CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE
} from '#shared/connector-cloud-features'
import {
  cycleKey,
  openTarget,
  reconcileUnlinkedOpenIntents,
  type BotItemSlackDrainDeps,
  type DrainPassCtx,
  type DrainRuntime,
  type SlackDrainUnlinkedBinding,
  type TimerHandle
} from './bot-item-slack-drain-confirm'
import {
  runRefreshPass,
  SLACK_ITEM_ASK_REFRESH_INTERVAL_MS,
  slackCardOf
} from './bot-item-slack-drain-refresh'
import { drainDirtyPages } from './bot-item-slack-drain-step'

export type { BotItemSlackDrainDeps } from './bot-item-slack-drain-confirm'

const unrefTimer = (fn: () => void, ms: number): TimerHandle => {
  const t = setTimeout(fn, ms)
  t.unref?.()
  return { cancel: () => clearTimeout(t) }
}

export class BotItemSlackDrain {
  private disposed = false
  private epoch = 0
  private abort = new AbortController()
  private loop: Promise<void> | null = null
  private rerun = false
  private refreshNeeded = false
  private readonly active = new Set<string>()
  private backoff: { timer: TimerHandle; at: number } | null = null
  private refreshTimer: TimerHandle | null = null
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
      cardsRefused: false,
      settleGen: 0,
      confirmTimers: new Map(),
      confirmGen: new Map()
    }
  }

  receiptOf = (uid: string, cycle: number) => this.rt.receipts.get(cycleKey(uid, cycle))
  resetForSwitch = () => this.stopEpoch('switch', false)
  dispose = () => this.stopEpoch('disposed', true)
  onHello = () => {
    if (!this.disposed) {
      this.rt.cardsRefused = false
      this.rt.retries.clear()
      this.rt.deferred.clear()
      this.rt.settleGen += 1
      this.backoff?.timer.cancel()
      this.backoff = null
      this.armRefresh()
      this.refreshNeeded = true
      this.nudge()
    }
  }

  /** Whether the question just written on an item comes as a card. If not it is given up for good, so
   *  the assistant can ask it in words without a card following later. An open card with another
   *  question stays as it is. */
  cardComes = (uid: string): Promise<boolean> =>
    this.judgeCard(uid).catch((error: unknown) => {
      // The question is saved and its card still waits here, so asking in words could double it.
      this.rt.warn(error)
      return true
    })

  private judgeCard = async (uid: string): Promise<boolean> => {
    const [store, hostId] = await Promise.all([this.deps.existingStore(), this.deps.hostId()])
    const open = (await store?.slackIntentsForItem(uid))?.find((i) => i.state === 'open')
    if (!store || !open || (await store.get(uid))?.questionEvent !== open.desiredEvent) {
      return false
    }
    const mine = open.hostId === hostId && open.accountId === this.deps.accountId()
    const card = mine ? await slackCardOf(this.rt, store, open).catch(() => null) : null
    if (card?.kind === 'card') {
      return true
    }
    if ((await store.retireSlackIntents(openTarget(open), 'moved_on', this.rt.now())) === 0) {
      return await this.judgeCard(uid)
    }
    this.nudge()
    return false
  }

  refreshOpenCards = (): void => {
    if (!this.disposed) {
      this.refreshNeeded = true
      this.startLoop()
    }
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
      while ((this.rerun || this.refreshNeeded) && !this.disposed) {
        if (this.rerun) {
          this.rerun = false
          await this.guarded((ep, sig) => this.drainPass(ep, sig))
        } else if (this.refreshNeeded && !this.disposed) {
          this.refreshNeeded = false
          const canRefresh = () => this.cloudSupportsRefresh()
          if (canRefresh()) {
            await this.guarded((ep, sig) => runRefreshPass(this.rt, ep, sig, canRefresh))
          }
        }
      }
    })().finally(() => {
      this.loop = null
      if ((this.rerun || this.refreshNeeded) && !this.disposed) {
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
      await reconcileUnlinkedOpenIntents({ rt: this.rt, store, epoch, signal })
      if (!this.rt.stale(epoch, signal)) {
        this.nudge()
      }
    })

  private cloudSupportsRefresh(): boolean {
    const features = this.deps.cloudFeatures()
    return (
      features?.has(CONNECTOR_ITEM_ASK_CARD_FEATURE) === true &&
      features.has(CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE) &&
      Boolean(this.deps.knownAccountId())
    )
  }

  private armRefresh(): void {
    this.refreshTimer?.cancel()
    this.refreshTimer = null
    if (this.disposed || !this.cloudSupportsRefresh()) {
      return
    }
    const ep = this.epoch
    this.refreshTimer = this.rt.setTimer(() => {
      this.refreshTimer = null
      if (
        this.disposed ||
        this.epoch !== ep ||
        !this.cloudSupportsRefresh() ||
        this.deps.hasActiveHello?.() === false
      ) {
        return
      }
      this.refreshOpenCards()
      this.armRefresh()
    }, SLACK_ITEM_ASK_REFRESH_INTERVAL_MS)
  }

  onUnlinked = (b: SlackDrainUnlinkedBinding): Promise<void> =>
    b.source !== (this.deps.local?.source ?? 'slack')
      ? Promise.resolve()
      : this.guarded(async (epoch, signal) => {
          const [hostId, store] = await Promise.all([this.deps.hostId(), this.deps.existingStore()])
          if (!hostId || !store || this.rt.stale(epoch, signal)) {
            return
          }
          const t = {
            hostId,
            source: this.deps.local?.source ?? 'slack',
            externalId: b.externalId,
            ...(b.botId ? { botId: b.botId } : {})
          }
          if (
            (await store.retireSlackIntents(t, 'moved_on', this.rt.now())) > 0 &&
            !this.rt.stale(epoch, signal)
          ) {
            this.nudge()
          }
        })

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
    this.refreshTimer?.cancel()
    this.refreshTimer = null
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
    this.rerun = false
  }

  private async drainPass(epoch: number, signal: AbortSignal): Promise<void> {
    // In-memory gates only: every item write lands here, before the filesystem or bots DB worker.
    // What the cloud offers gates new cards alone, never the closing of one.
    if (!this.deps.cloudFeatures()) {
      return
    }
    const accountId = this.deps.knownAccountId()
    if (!accountId) {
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
    const now = this.rt.now()
    let next = Infinity
    for (const [k, s] of this.rt.retries) {
      if (!seen.has(k)) {
        this.rt.retries.delete(k)
      } else if (!s.exhausted && s.nextAt < next) {
        next = s.nextAt
      }
    }
    if (!Number.isFinite(next) || (this.backoff && this.backoff.at > next)) {
      this.backoff?.timer.cancel()
      this.backoff = null
    }
    if (Number.isFinite(next) && !this.backoff) {
      this.backoff = {
        at: next,
        timer: this.rt.setTimer(
          () => ((this.backoff = null), this.nudge()),
          Math.max(1, next - now)
        )
      }
    }
  }
}
