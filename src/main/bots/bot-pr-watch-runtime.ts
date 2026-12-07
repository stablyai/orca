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
  type BotPrWatchDeliveryChange,
  type BotPrWatchDeliveryDeps,
  type BotPrWatchStoreHandle
} from './bot-pr-watch-delivery'
import {
  createBotPrWatchMetaCache,
  lookupCachedPr,
  resolveDeliveryPrSubject,
  type BotPrWatchLiveMeta,
  type TriggerDelivery
} from './bot-pr-watch-github'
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
  fetchPrMeta: (prSubject: string, signal?: AbortSignal) => Promise<BotPrWatchLiveMeta | null>
  now?: () => number
}
const keyOf = (botId: string, pr: string) => `${botId}\0${pr}`,
  warn = (err: unknown) => console.warn('[bots] pr-watch runtime error', err),
  noop = () => undefined
export class BotPrWatchRuntime {
  private readonly now: () => number
  private readonly ac = new AbortController()
  private readonly meta: ReturnType<typeof createBotPrWatchMetaCache>
  private readonly listeners = new Set<() => void>()
  private readonly prLanes = new Map<string, Promise<void>>()
  private readonly active = new Map<string, BotPrWatchRecord>()
  private readonly pending = { global: false, bots: new Set<string>(), uids: new Set<string>() }
  private drain: Promise<void> | null = null
  private prevEligible = new Set<string>()
  private started = false
  private stopped = false
  private dirty = false
  private maxSlots: number = CONNECTOR_CLIENT_LIMITS.maxHelloTriggers
  private sig = ''
  constructor(private readonly deps: BotPrWatchRuntimeDeps) {
    const isStopped = () => this.stopped
    this.now = deps.now ?? Date.now
    this.meta = createBotPrWatchMetaCache(deps.fetchPrMeta, this.now, this.ac.signal, isStopped)
  }
  onTriggersChanged = (fn: () => void) => (this.listeners.add(fn), () => this.listeners.delete(fn))
  onAutomationsChanged = () => void (!this.stopped && this.active.size > 0 && this.emitIfChanged())
  onHelloAnswered = () => void (!this.stopped && this.active.size > 0 && this.emitIfChanged())
  start = (): void => {
    if (!this.stopped && !this.started) {
      this.started = true
      this.prevEligible = new Set(this.eligibleBots().keys())
      void (this.prevEligible.size > 0 && ((this.pending.global = true), this.kickDrain()))
    }
  }
  dispose = (): void => {
    this.stopped = true
    this.ac.abort()
    this.clearPending()
    ;[this.meta, this.active, this.listeners].forEach((m) => m.clear())
  }
  onBotsOrSettingsChanged = (): void => {
    if (this.stopped) {
      return
    }
    const next = new Set(this.eligibleBots().keys()),
      prev = this.prevEligible
    this.prevEligible = next
    if (next.size === 0) {
      void (
        (prev.size > 0 || this.active.size > 0) &&
        (this.clearPending(), this.active.clear(), this.emitIfChanged())
      )
    } else if (prev.size === 0) {
      this.pending.global = this.dirty = true
      this.kickDrain()
    } else {
      const added = [...next].filter((id) => !prev.has(id))
      const dropped =
        [...prev].some((id) => !next.has(id)) && this.dropActive((w) => !next.has(w.botId))
      added.forEach((id) => this.pending.bots.add(id))
      void (added.length > 0
        ? ((this.dirty = true), this.kickDrain())
        : dropped && this.emitIfChanged())
    }
  }
  onItemsChanged(scope: Pick<BotChangeScope, 'botIds' | 'kindBots' | 'itemUids'>): void {
    if (this.stopped || this.eligibleBots().size === 0) {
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
  triggers(maxSlots = this.maxSlots): ConnectorTrigger[] {
    this.maxSlots = Math.max(0, maxSlots)
    if (this.stopped || this.eligibleBots().size === 0 || this.maxSlots === 0) {
      return []
    }
    const { bots, includeGitHub2 } = this.deps
    return buildBotPrWatchTriggers(
      [...this.active.values()],
      bots(),
      this.maxSlots,
      includeGitHub2(),
      this.explicitPrs()
    )
  }
  async flush(): Promise<void> {
    while (!this.stopped && this.hasPending()) {
      this.kickDrain()
      await this.drain
    }
  }
  async handleTriggerDelivery(d: TriggerDelivery): Promise<boolean> {
    if (
      this.stopped ||
      d.event.webhook !== undefined ||
      d.automationId !== botPrWatchAutomationId(d.botId)
    ) {
      return false
    }
    const ev = d.event,
      parsed = parseBotPrWatchTriggerId(d.triggerId),
      pr = parsed ? resolveDeliveryPrSubject(parsed.subject, ev) : null
    if (!parsed || !pr) {
      return false
    }
    return this.inPrLane(pr, async () => {
      const store = !this.stopped ? await this.deps.existingStore() : null
      return !store || this.stopped
        ? false
        : admitBotPrWatchDelivery(this.deps, {
            store,
            botId: d.botId,
            pr,
            eventKind: parsed.event,
            event: ev,
            now: this.now(),
            signal: this.ac.signal,
            isStopped: () => this.stopped,
            isWatchActive: (uid) => this.active.get(keyOf(d.botId, pr))?.itemUid === uid,
            flushIfPending: () => (this.hasPending() ? this.flush() : null),
            hasPendingItem: (uid) => this.pending.uids.has(uid),
            snapshot: () => ({
              settings: this.deps.settings(),
              eligible: this.eligibleBots(),
              hasExplicit: this.explicitPrs().has(pr)
            }),
            fetchMeta: (s, sha, bypass) => this.meta.fetch(s, sha, bypass),
            onChanged: (out) => this.applyChange(out)
          })
    })
  }
  private applyChange({ terminalPr, updated, clearMetaPr }: BotPrWatchDeliveryChange): void {
    if (this.stopped) {
      return
    }
    void ((clearMetaPr || terminalPr) && this.meta.delete((clearMetaPr ?? terminalPr)!))
    const chg = terminalPr
      ? this.dropActive((w) => w.prSubject === terminalPr)
      : Boolean(updated && this.upsertActive(updated))
    void (chg && this.emitIfChanged())
  }
  private clearPending = () =>
    void ((this.pending.global = false), this.pending.bots.clear(), this.pending.uids.clear())
  private hasQueued = () =>
    Boolean(this.pending.global || this.pending.bots.size || this.pending.uids.size)
  private hasPending = () => Boolean(this.drain || this.hasQueued())
  private kickDrain(): void {
    if (!this.drain && !this.stopped) {
      this.drain = this.drainPending()
        .catch(warn)
        .finally(() => (this.drain = null))
    }
  }
  private async drainPending(): Promise<void> {
    while (!this.stopped && this.hasQueued()) {
      const scopes: BotPrWatchSyncScope[] = this.pending.global
        ? [{ botId: null }]
        : [
            ...[...this.pending.bots].map((botId) => ({ botId })),
            ...[...this.pending.uids].map((itemUid) => ({ itemUid }))
          ]
      this.clearPending()
      const eligible = this.eligibleBots()
      const store = eligible.size > 0 ? await this.deps.existingStore() : null
      if (this.stopped) {
        return
      }
      if (!store) {
        if (this.active.size > 0 || this.dirty) {
          this.active.clear()
          this.dirty = false
          this.emitIfChanged()
        }
        continue
      }
      let changed = false
      for (const scope of scopes) {
        const res = await store.prWatchSync(scope, this.now())
        if (this.stopped) {
          return
        }
        const applied =
          'itemUid' in scope
            ? (res.updatedWatches ?? []).reduce((c, w) => this.upsertActive(w) || c, false)
            : this.replaceScope(scope.botId, res.activeWatches ?? [])
        changed = applied || changed
        for (const c of res.candidates) {
          const d = eligible.has(c.botId)
            ? lookupCachedPr(this.deps.githubCache().pr, c.prSubject)?.data
            : undefined
          if (!eligible.has(c.botId) || d?.state === 'merged' || d?.state === 'closed') {
            continue
          }
          const headSha = d?.headSha ?? null,
            draft = d ? d.state === 'draft' : null
          const { watch } = await store.prWatchArm({ ...c, headSha, draft, now: this.now() })
          if (this.stopped) {
            return
          }
          changed = (watch ? this.upsertActive(watch) : false) || changed
        }
      }
      if (changed || this.dirty) {
        this.dirty = false
        this.emitIfChanged()
      }
    }
  }
  private replaceScope(botId: string | null, next: readonly BotPrWatchRecord[]): boolean {
    const seen = new Set<string>()
    const added = next.reduce(
      (c, w) =>
        isWatchActive(w) ? (seen.add(keyOf(w.botId, w.prSubject)), this.upsertActive(w) || c) : c,
      false
    )
    return this.dropActive((w, k) => (!botId || w.botId === botId) && !seen.has(k)) || added
  }
  private dropActive = (pred: (w: BotPrWatchRecord, k: string) => boolean) =>
    [...this.active].reduce((c, [k, w]) => (pred(w, k) ? this.active.delete(k) || c : c), false)
  private upsertActive(w: BotPrWatchRecord): boolean {
    const k = keyOf(w.botId, w.prSubject),
      prev = this.active.get(k)
    if (!isWatchActive(w)) {
      return this.active.delete(k)
    }
    return prev?.updatedAt === w.updatedAt && prev.itemUid === w.itemUid && prev.chatId === w.chatId
      ? false
      : (this.active.set(k, w), true)
  }
  private emitIfChanged(): void {
    const sig = !this.stopped ? botPrWatchTriggersSignature(this.triggers(this.maxSlots)) : this.sig
    if (sig !== this.sig) {
      this.sig = sig
      this.listeners.forEach((fn) => fn())
    }
  }
  private eligibleBots = () => {
    const list = this.deps.botsEnabled() ? this.deps.bots() : []
    return new Map(
      list.filter((b) => !b.paused && Boolean(b.github)).map((b) => [b.id, b] as const)
    )
  }
  private explicitPrs = () =>
    new Set(this.deps.automations().flatMap((a) => watchedExplicitPrSubject(a) ?? []))
  private inPrLane<T>(pr: string, op: () => Promise<T>): Promise<T> {
    const next = (this.prLanes.get(pr) ?? Promise.resolve()).catch(noop).then(op)
    const tail = next.then(noop, noop)
    this.prLanes.set(pr, tail)
    void tail.finally(() => void (this.prLanes.get(pr) === tail && this.prLanes.delete(pr)))
    return next
  }
}
