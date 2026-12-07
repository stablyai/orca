// Persistent bot PR-watch runtime: cold-start recovery, item sync, per-PR lanes, and trigger routing.
import type { Automation } from '../../shared/automations/automation-definition'
import type { Bot } from '../../shared/bot-types'
import type { BotChangeScope } from '../../shared/bots/bot-change-scope'
import * as cc from '../../shared/connectors/connector-cloud-contract'
import * as dl from './bot-pr-watch-delivery'
import * as gh from './bot-pr-watch-github'
import type { BotPrWatchSyncScope } from './bot-pr-watch-tables'
import * as tr from './bot-pr-watch-triggers'
export type BotPrWatchRuntimeDeps = dl.BotPrWatchDeliveryDeps & {
  bots: () => readonly Bot[]
  botsEnabled: () => boolean
  automations: () => readonly Pick<Automation, 'enabled' | 'bot' | 'on' | 'once' | 'dtstart'>[]
  existingStore: () => Promise<dl.BotPrWatchStoreHandle | null>
  includeGitHub2: () => boolean
  fetchPrMeta: (prSubject: string, signal?: AbortSignal) => Promise<gh.BotPrWatchLiveMeta | null>
  now?: () => number
}
const keyOf = (botId: string, pr: string) => `${botId}\0${pr}`,
  warn = (err: unknown) => console.warn('[bots] pr-watch runtime error', err)
export class BotPrWatchRuntime {
  private readonly now: () => number
  private readonly ac = new AbortController()
  private readonly meta: ReturnType<typeof gh.createBotPrWatchMetaCache>
  private readonly listeners = new Set<() => void>()
  private readonly inPrLane = gh.createPrLaneQueue()
  private readonly active = new Map<string, tr.BotPrWatchRecord>()
  private readonly pending = { global: false, bots: new Set<string>(), uids: new Set<string>() }
  private drain: Promise<void> | null = null
  private prevEligible = new Set<string>()
  private f = { on: false, dirty: false, err: false, retry: false }
  private maxSlots: number = cc.CONNECTOR_CLIENT_LIMITS.maxHelloTriggers
  private sig = ''
  constructor(private readonly deps: BotPrWatchRuntimeDeps) {
    this.now = deps.now ?? Date.now
    this.meta = gh.createBotPrWatchMetaCache(deps.fetchPrMeta, this.now, this.ac.signal)
  }
  onTriggersChanged = (fn: () => void) => (this.listeners.add(fn), () => this.listeners.delete(fn))
  onAutomationsChanged = () =>
    void (!this.ac.signal.aborted && this.active.size && this.emitIfChanged())
  onHelloAnswered = this.onAutomationsChanged
  start = (): void => {
    if (!this.ac.signal.aborted && !this.f.on) {
      this.f.on = true
      this.prevEligible = new Set(this.eligibleBots().keys())
      void (this.prevEligible.size > 0 && ((this.pending.global = true), this.kickDrain()))
    }
  }
  dispose = (): void => {
    this.ac.abort()
    this.clearPending()
    ;[this.meta, this.active, this.listeners].forEach((m) => m.clear())
  }
  onBotsOrSettingsChanged = (): void => {
    if (this.ac.signal.aborted) {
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
      this.pending.global = this.f.dirty = true
      this.kickDrain()
    } else {
      const added = [...next].filter((id) => !prev.has(id))
      const dropped =
        [...prev].some((id) => !next.has(id)) && this.dropActive((w) => !next.has(w.botId))
      added.forEach((id) => this.pending.bots.add(id))
      void (added.length > 0
        ? ((this.f.dirty = true), this.kickDrain())
        : dropped && this.emitIfChanged())
    }
  }
  onItemsChanged(scope: Pick<BotChangeScope, 'botIds' | 'kindBots' | 'itemUids'>): void {
    if (this.ac.signal.aborted || this.eligibleBots().size === 0) {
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
  triggers(maxSlots = this.maxSlots): cc.ConnectorTrigger[] {
    this.maxSlots = Math.max(0, maxSlots)
    return this.ac.signal.aborted || this.eligibleBots().size === 0 || this.maxSlots === 0
      ? []
      : tr.buildBotPrWatchTriggers(
          [...this.active.values()],
          this.deps.bots(),
          this.maxSlots,
          this.deps.includeGitHub2(),
          this.explicitPrs()
        )
  }
  async flush(): Promise<void> {
    this.f.err = false
    while (!this.ac.signal.aborted && this.hasPending() && !this.f.err) {
      this.kickDrain()
      await this.drain
    }
  }
  async handleTriggerDelivery(d: gh.TriggerDelivery): Promise<boolean> {
    if (
      this.ac.signal.aborted ||
      d.event.webhook !== undefined ||
      d.automationId !== tr.botPrWatchAutomationId(d.botId)
    ) {
      return false
    }
    const ev = d.event,
      parsed = tr.parseBotPrWatchTriggerId(d.triggerId),
      pr = parsed ? gh.resolveDeliveryPrSubject(parsed.subject, ev) : null
    if (!parsed || !pr) {
      return false
    }
    return this.inPrLane(pr, async () => {
      const store = !this.ac.signal.aborted ? await this.deps.existingStore() : null
      return !store || this.ac.signal.aborted
        ? false
        : dl.admitBotPrWatchDelivery(this.deps, {
            store,
            botId: d.botId,
            pr,
            eventKind: parsed.event,
            event: ev,
            now: this.now(),
            signal: this.ac.signal,
            isWatchActive: (uid) => this.ownsPr(d.botId, pr, uid),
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
  private ownsPr(botId: string, pr: string, uid: string): boolean {
    const el = this.active.get(keyOf(botId, pr))?.itemUid === uid ? this.eligibleBots() : null
    return Boolean(
      el &&
      tr.resolveBotPrWatchOwner(
        [...this.active.values()].filter((w) => w.prSubject === pr && el.has(w.botId)),
        this.explicitPrs().has(pr)
      )?.botId === botId
    )
  }
  private applyChange({ terminalPr, updated, clearMetaPr }: dl.BotPrWatchDeliveryChange): void {
    if (!this.ac.signal.aborted) {
      void ((clearMetaPr || terminalPr) && this.meta.delete((clearMetaPr ?? terminalPr)!))
      const chg = terminalPr
        ? this.dropActive((w) => w.prSubject === terminalPr)
        : Boolean(updated && this.upsertActive(updated))
      void (chg && this.emitIfChanged())
    }
  }
  private clearPending = () =>
    void ((this.pending.global = false), this.pending.bots.clear(), this.pending.uids.clear())
  private hasQueued = () =>
    Boolean(this.pending.global || this.pending.bots.size || this.pending.uids.size)
  private hasPending = () => Boolean(this.drain || this.hasQueued())
  private kickDrain = () =>
    void (
      !this.drain &&
      !this.ac.signal.aborted &&
      (this.drain = this.drainPending()
        .catch(warn)
        .finally(() => (this.drain = null)))
    )
  private async drainPending(): Promise<void> {
    const sig = this.ac.signal
    this.f.err = false
    while (!sig.aborted && this.hasQueued()) {
      const scopes: BotPrWatchSyncScope[] = this.pending.global
        ? [{ botId: null }]
        : [
            ...[...this.pending.bots].map((botId) => ({ botId })),
            ...[...this.pending.uids].map((itemUid) => ({ itemUid }))
          ]
      this.clearPending()
      const eligible = this.eligibleBots()
      let changed = false,
        idx = 0
      try {
        const store = eligible.size > 0 ? await this.deps.existingStore() : null
        if (sig.aborted || !store) {
          void (
            !sig.aborted &&
            (this.active.size > 0 || this.f.dirty) &&
            (this.active.clear(), (this.f.dirty = false), this.emitIfChanged())
          )
          continue
        }
        for (; idx < scopes.length && !sig.aborted; idx++) {
          const scope = scopes[idx]!,
            res = await store.prWatchSync(scope, this.now())
          if (sig.aborted) {
            return
          }
          changed =
            ('itemUid' in scope
              ? (res.updatedWatches ?? []).reduce((c, w) => this.upsertActive(w) || c, false)
              : this.replaceScope(scope.botId, res.activeWatches ?? [])) || changed
          for (const c of res.candidates) {
            const d = eligible.has(c.botId)
              ? gh.lookupCachedPr(this.deps.githubCache().pr, c.prSubject)?.data
              : undefined
            if (!eligible.has(c.botId) || d?.state === 'merged') {
              continue
            }
            const headSha = d?.headSha ?? null,
              draft = d ? d.state === 'draft' : null
            const { watch } = await store.prWatchArm({ ...c, headSha, draft, now: this.now() })
            if (sig.aborted) {
              return
            }
            changed = (watch ? this.upsertActive(watch) : false) || changed
          }
        }
      } catch (err) {
        warn(err)
        this.f.err = true
        for (const s of scopes.slice(idx)) {
          void ('itemUid' in s
            ? this.pending.uids.add(s.itemUid)
            : s.botId
              ? this.pending.bots.add(s.botId)
              : (this.pending.global = true))
        }
        if (!sig.aborted && !this.f.retry) {
          this.f.retry = true
          void gh.waitAbortable(5_000, sig).then((ok) => {
            this.f.retry = false
            void (ok && !sig.aborted && this.hasQueued() && this.kickDrain())
          })
        }
        return
      } finally {
        void (
          !sig.aborted &&
          (changed || this.f.dirty) &&
          ((this.f.dirty = false), this.emitIfChanged())
        )
      }
    }
  }
  private replaceScope(botId: string | null, next: readonly tr.BotPrWatchRecord[]): boolean {
    const seen = new Set<string>()
    const added = next.reduce(
      (c, w) =>
        tr.isWatchActive(w)
          ? (seen.add(keyOf(w.botId, w.prSubject)), this.upsertActive(w) || c)
          : c,
      false
    )
    return this.dropActive((w, k) => (!botId || w.botId === botId) && !seen.has(k)) || added
  }
  private dropActive = (pred: (w: tr.BotPrWatchRecord, k: string) => boolean) =>
    [...this.active].reduce((c, [k, w]) => (pred(w, k) ? this.active.delete(k) || c : c), false)
  private upsertActive(w: tr.BotPrWatchRecord): boolean {
    const k = keyOf(w.botId, w.prSubject),
      prev = this.active.get(k)
    return !tr.isWatchActive(w)
      ? this.active.delete(k)
      : prev?.updatedAt === w.updatedAt && prev.itemUid === w.itemUid && prev.chatId === w.chatId
        ? false
        : (this.active.set(k, w), true)
  }
  private emitIfChanged(): void {
    const sig = this.ac.signal.aborted
      ? this.sig
      : tr.botPrWatchTriggersSignature(this.triggers(this.maxSlots))
    void (sig !== this.sig && ((this.sig = sig), this.listeners.forEach((fn) => fn())))
  }
  private eligibleBots = () =>
    new Map(
      (this.deps.botsEnabled() ? this.deps.bots() : [])
        .filter((b) => !b.paused && Boolean(b.github))
        .map((b) => [b.id, b] as const)
    )
  private explicitPrs = () =>
    new Set(this.deps.automations().flatMap((a) => tr.watchedExplicitPrSubject(a) ?? []))
}
