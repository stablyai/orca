// Persistent bot PR-watch runtime: cold-start recovery, item sync, per-PR lanes, and trigger routing.
import type { Automation } from '../../shared/automations/automation-definition'
import type { Bot } from '../../shared/bot-types'
import type { BotChangeScope } from '../../shared/bots/bot-change-scope'
import {
  CONNECTOR_CLIENT_LIMITS,
  type ConnectorTrigger
} from '../../shared/connectors/connector-cloud-contract'
import {
  admitBotPrWatchDelivery,
  lookupCachedPr,
  resolveDeliveryPrSubject,
  type BotPrWatchDeliveryDeps,
  type BotPrWatchLiveMeta,
  type BotPrWatchStoreHandle,
  type TriggerDelivery
} from './bot-pr-watch-delivery'
import type { BotPrWatchSyncScope } from './bot-pr-watch-tables'
import {
  botPrWatchAutomationId,
  botPrWatchTriggersSignature,
  buildBotPrWatchTriggers,
  isWatchActive,
  parseBotPrWatchTriggerId,
  watchedExplicitPrSubject,
  type BotPrWatchRecord
} from './bot-pr-watch-triggers'

export type BotPrWatchRuntimeDeps = BotPrWatchDeliveryDeps & {
  bots: () => readonly Bot[]
  botsEnabled: () => boolean
  automations: () => readonly Pick<Automation, 'enabled' | 'bot' | 'on' | 'once' | 'dtstart'>[]
  existingStore: () => Promise<BotPrWatchStoreHandle | null>
  includeGitHub2: () => boolean
  fetchPrMeta: (prSubject: string) => Promise<BotPrWatchLiveMeta | null>
  now?: () => number
}

const warn = (err: unknown) => console.warn('[bots] pr-watch runtime error', err)

export class BotPrWatchRuntime {
  private readonly now: () => number
  private readonly listeners = new Set<() => void>()
  private readonly prLanes = new Map<string, Promise<void>>()
  private readonly metaFetches = new Map<string, Promise<BotPrWatchLiveMeta | null>>()
  private readonly pending = { global: false, bots: new Set<string>(), uids: new Set<string>() }
  private drain: Promise<void> | null = null
  private started = false
  private stopped = false
  private activeWatches: BotPrWatchRecord[] = []
  private lastMaxSlots = CONNECTOR_CLIENT_LIMITS.maxHelloTriggers
  private lastSig = ''

  constructor(private readonly deps: BotPrWatchRuntimeDeps) {
    this.now = deps.now ?? Date.now
  }

  onTriggersChanged = (fn: () => void) => (this.listeners.add(fn), () => this.listeners.delete(fn))
  onHelloAnswered = (): void => this.emitIfChanged()
  onAutomationsChanged = (): void => this.emitIfChanged()
  start = (): void => {
    if (!this.stopped && !this.started) {
      this.started = true
      this.pending.global = true
      this.kickDrain()
    }
  }
  dispose = (): void => {
    this.stopped = true
    this.pending.global = false
    this.pending.bots.clear()
    this.pending.uids.clear()
    this.activeWatches = []
    this.listeners.clear()
  }
  onBotsOrSettingsChanged = (): void => {
    if (this.stopped) {
      return
    }
    if (this.isWakeEnabled()) {
      this.pending.global = true
      this.kickDrain()
    } else {
      this.activeWatches = []
      this.emitIfChanged()
    }
  }

  onItemsChanged(scope: Pick<BotChangeScope, 'botIds' | 'kindBots' | 'itemUids'>): void {
    if (this.stopped || !this.isWakeEnabled()) {
      return
    }
    const bots = scope.kindBots?.items ?? scope.botIds
    if (scope.itemUids) {
      Object.values(scope.itemUids).forEach((us) => us.forEach((u) => this.pending.uids.add(u)))
      bots?.filter((id) => !(id in scope.itemUids!)).forEach((id) => this.pending.bots.add(id))
    } else if (bots?.length) {
      bots.forEach((id) => this.pending.bots.add(id))
    } else {
      this.pending.global = true
    }
    this.kickDrain()
  }

  triggers(maxSlots = this.lastMaxSlots): ConnectorTrigger[] {
    this.lastMaxSlots = Math.max(0, maxSlots)
    return this.stopped || !this.isWakeEnabled() || this.lastMaxSlots === 0
      ? []
      : buildBotPrWatchTriggers(
          this.activeWatches,
          this.deps.bots(),
          this.lastMaxSlots,
          this.deps.includeGitHub2(),
          this.explicitPrs()
        )
  }

  async flush(): Promise<void> {
    while (!this.stopped && this.hasPendingSync()) {
      this.kickDrain()
      await this.drain
    }
  }

  async handleTriggerDelivery(delivery: TriggerDelivery): Promise<boolean> {
    if (
      this.stopped ||
      delivery.event.webhook !== undefined ||
      delivery.automationId !== botPrWatchAutomationId(delivery.botId)
    ) {
      return false
    }
    const parsed = parseBotPrWatchTriggerId(delivery.triggerId)
    const pr = parsed ? resolveDeliveryPrSubject(parsed.subject, delivery.event) : null
    if (!parsed || !pr) {
      return false
    }
    return this.inPrLane(pr, async () => {
      const store = !this.stopped ? await this.deps.existingStore() : null
      if (this.stopped || !store) {
        return !this.stopped
      }
      let watches = await store.prWatchByPr(pr),
        watch = watches.find((w) => w.botId === delivery.botId)
      if (!watch && this.hasPendingSync()) {
        await this.flush()
        if (this.stopped) {
          return false
        }
        watches = await store.prWatchByPr(pr)
        watch = watches.find((w) => w.botId === delivery.botId)
      }
      if (!watch || watch.lastKey === delivery.event.key) {
        return true
      }
      await admitBotPrWatchDelivery(this.deps, {
        store,
        watches,
        watch,
        botId: delivery.botId,
        pr,
        eventKind: parsed.event,
        event: delivery.event,
        eligible: this.eligibleBots(),
        hasExplicit: this.explicitPrs().has(pr),
        now: this.now(),
        fetchMeta: (s) => this.fetchMetaDeduped(s),
        onChanged: ({ terminalPr, updated }) => {
          if (terminalPr) {
            this.activeWatches = this.activeWatches.filter((w) => w.prSubject !== terminalPr)
          } else if (updated) {
            this.upsertActive(updated)
          }
          this.emitIfChanged()
        }
      })
      return true
    })
  }

  private hasPendingSync = () =>
    Boolean(this.drain || this.pending.global || this.pending.bots.size || this.pending.uids.size)

  private kickDrain(): void {
    if (this.drain || this.stopped) {
      return
    }
    this.drain = (async () => {
      while (
        !this.stopped &&
        (this.pending.global || this.pending.bots.size || this.pending.uids.size)
      ) {
        const scopes: BotPrWatchSyncScope[] = this.pending.global
          ? [{ botId: null }]
          : [
              ...[...this.pending.bots].map((botId) => ({ botId })),
              ...[...this.pending.uids].map((itemUid) => ({ itemUid }))
            ]
        this.pending.global = false
        this.pending.bots.clear()
        this.pending.uids.clear()
        const store = this.isWakeEnabled() ? await this.deps.existingStore() : null
        if (!store || this.stopped) {
          this.activeWatches = []
          this.emitIfChanged()
          continue
        }
        const now = this.now(),
          eligible = this.eligibleBots()
        for (const scope of scopes) {
          if (this.stopped) {
            return
          }
          const res = await store.prWatchSync(scope, now)
          if ('itemUid' in scope) {
            res.updatedWatches?.forEach((w) => this.upsertActive(w))
          } else {
            this.activeWatches = scope.botId
              ? [
                  ...this.activeWatches.filter((w) => w.botId !== scope.botId),
                  ...(res.activeWatches ?? [])
                ]
              : (res.activeWatches ?? [])
          }
          for (const c of res.candidates) {
            if (this.stopped || !eligible.has(c.botId)) {
              continue
            }
            const cached = lookupCachedPr(this.deps.githubCache().pr, c.prSubject)?.data
            if (cached?.state === 'merged' || cached?.state === 'closed') {
              continue
            }
            const { watch } = await store.prWatchArm({
              ...c,
              headSha: cached?.headSha ?? null,
              draft: cached ? cached.state === 'draft' : null,
              now: this.now()
            })
            if (watch) {
              this.upsertActive(watch)
            }
          }
        }
        this.emitIfChanged()
      }
    })()
      .catch(warn)
      .finally(() => (this.drain = null))
  }

  private upsertActive(w: BotPrWatchRecord): void {
    const rest = this.activeWatches.filter(
      (e) => !(e.botId === w.botId && e.prSubject === w.prSubject)
    )
    this.activeWatches = isWatchActive(w) ? [w, ...rest] : rest
  }

  private emitIfChanged(): void {
    const sig = botPrWatchTriggersSignature(this.triggers(this.lastMaxSlots))
    if (sig !== this.lastSig) {
      this.lastSig = sig
      this.listeners.forEach((fn) => fn())
    }
  }

  private isWakeEnabled = () =>
    this.deps.botsEnabled() &&
    (this.deps.settings().prWatch?.mode ?? 'wake') === 'wake' &&
    this.eligibleBots().size > 0
  private eligibleBots = () =>
    new Map(
      this.deps
        .bots()
        .filter((b) => !b.paused && Boolean(b.github))
        .map((b) => [b.id, b] as const)
    )
  private explicitPrs = () =>
    new Set(this.deps.automations().flatMap((a) => watchedExplicitPrSubject(a) ?? []))
  private fetchMetaDeduped = (pr: string) => {
    let req = this.metaFetches.get(pr)
    if (!req) {
      req = this.deps
        .fetchPrMeta(pr)
        .catch(() => null)
        .finally(() => this.metaFetches.delete(pr))
      this.metaFetches.set(pr, req)
    }
    return req
  }

  private inPrLane<T>(pr: string, op: () => Promise<T>): Promise<T> {
    const next = (this.prLanes.get(pr) ?? Promise.resolve()).catch(() => undefined).then(op)
    const done = () => undefined,
      tail = next.then(done, done)
    this.prLanes.set(pr, tail)
    void tail.finally(() => this.prLanes.get(pr) === tail && this.prLanes.delete(pr))
    return next
  }
}
