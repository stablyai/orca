import { BOT_ITEM_STATUSES, isOpenBotItemStatus } from '../../shared/bots/bot-items'
import type { Automation } from '../../shared/automations/automation-definition'
import {
  normalizePrWatchSubject,
  watchedPrSubject
} from '../../shared/automations/automation-pr-watch'
import type { AutomationService } from '../automations/automation-service'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BotPrWatchService } from './bot-pr-watch-service'

const boundServices = new WeakMap<AutomationService, BotPrWatchService>()

/** Binds persistent bot PR watching to the runtime scheduler and bot item lifecycle. */
export function bindBotPrWatchToAutomations(
  service: AutomationService,
  store: Store,
  runtime: OrcaRuntimeService
): BotPrWatchService {
  const existing = boundServices.get(service)
  if (existing) {
    return existing
  }
  const prWatch = new BotPrWatchService({
    bots: () => (runtime.bots.enabled() ? runtime.bots.list() : []),
    automations: () => store.listAutomations(),
    settings: () => store.getSettings(),
    githubCache: () => store.getGitHubCache() ?? { pr: {}, issue: {} },
    createAutomation: (i) => runtime.createAutomation(i),
    updateAutomation: (id, u) => runtime.updateAutomation(id, u),
    deleteAutomation: (id) => runtime.deleteAutomation(id),
    handOffItem: async (uid, comment) => {
      const items = runtime.botItems.openedStore()
      const item = items ? await items.get(uid) : null
      if (items && item && isOpenBotItemStatus(item.status)) {
        await items.set(
          item.uid,
          { status: 'needs_you', comment },
          { kind: 'bot', botId: item.ownerBotId, chatId: item.chatId }
        )
        runtime.botItems.changed([item])
      }
    },
    inAutomationLane: (id, op) => service.runInAutomationLane(id, op)
  })
  boundServices.set(service, prWatch)
  let stopped = false
  let draining = false
  const pendingUids = new Set<string>()
  const pendingBulk = new Set<string>()
  const syncBatch = async (uids: readonly string[], bulkBots: readonly string[]) => {
    const itemsStore = runtime.botItems.openedStore()
    if (!itemsStore || stopped) {
      return
    }
    const allUids = new Set(uids)
    const byBotPr = new Map<string, Automation>()
    const byItem = new Map<string, Automation[]>()
    for (const w of store.listAutomations()) {
      const subj = w.bot ? watchedPrSubject(w) : null
      if (!subj || !w.bot) {
        continue
      }
      if (w.prWatch?.terminal) {
        await runtime.deleteAutomation(w.id).catch(() => undefined)
        continue
      }
      byBotPr.set(`${w.bot.botId}:${subj}`, w)
      const uid = w.prWatch?.itemUid
      if (uid) {
        byItem.set(uid, [...(byItem.get(uid) ?? []), w])
        if (bulkBots.includes(w.bot.botId)) {
          allUids.add(uid)
        }
      }
    }
    const openStatuses = BOT_ITEM_STATUSES.filter(isOpenBotItemStatus)
    for (const botId of bulkBots) {
      const res = await itemsStore
        .list({ botId, statuses: openStatuses, limit: 200 })
        .catch(() => null)
      res?.items.forEach((item) => allUids.add(item.uid))
    }
    for (const uid of allUids) {
      if (stopped) {
        return
      }
      try {
        const item = await itemsStore.get(uid)
        const watches = byItem.get(uid) ?? []
        if (!item) {
          continue
        }
        if (!isOpenBotItemStatus(item.status)) {
          if (watches.length > 0) {
            await prWatch.onItemClosed(
              item.uid,
              watches.map((w) => w.id)
            )
          }
          continue
        }
        for (const link of await itemsStore.links(item.uid)) {
          const pr = link.kind === 'pr' ? normalizePrWatchSubject(link.ref) : null
          const key = pr ? `${item.ownerBotId}:${pr}` : null
          if (pr && key && !byBotPr.has(key)) {
            const created = await prWatch.armForItemLink(item, pr)
            if (created) {
              byBotPr.set(key, created)
            }
          }
        }
        const minSeen =
          watches.length > 0
            ? Math.min(...watches.map((w) => w.prWatch?.lastOwnerEventId ?? 0))
            : Infinity
        if (item.lastEventId <= minSeen) {
          continue
        }
        const ownerEv = (await itemsStore.events(item.uid, minSeen, 20))
          .toReversed()
          .find((e) => e.actor.kind === 'owner' && e.id > minSeen)
        if (ownerEv) {
          await prWatch.onOwnerActivity(
            item.uid,
            ownerEv.id,
            watches.map((w) => w.id)
          )
        }
      } catch (err: unknown) {
        console.warn('[bots] pr-watch item sync failed for item', uid, err)
      }
    }
  }
  const drain = async () => {
    if (draining || stopped) {
      return
    }
    draining = true
    try {
      while (!stopped && (pendingUids.size > 0 || pendingBulk.size > 0)) {
        const uids = [...pendingUids]
        const bulk = [...pendingBulk]
        pendingUids.clear()
        pendingBulk.clear()
        await syncBatch(uids, bulk)
      }
    } finally {
      draining = false
    }
  }
  const unsubscribe = runtime.onClientEvent(
    (e) => {
      if (stopped || e.type !== 'botsChanged' || (e.kinds && !e.kinds.includes('items'))) {
        return
      }
      const list = e.itemUids
        ? Object.values(e.itemUids).flat()
        : (e.kindBots?.items ?? e.botIds ?? [])
      list.forEach((v) => (e.itemUids ? pendingUids : pendingBulk).add(v))
      void drain().catch((err: unknown) => console.warn('[bots] pr-watch item sync failed', err))
    },
    { consumesTerminalSideEffects: false }
  )
  service.prWatch = {
    admit: (a, e) => prWatch.admitEvent(a, e),
    remove: (id) => runtime.deleteAutomation(id),
    dispose: () => {
      stopped = true
      pendingUids.clear()
      pendingBulk.clear()
      unsubscribe()
    }
  }
  return prWatch
}
