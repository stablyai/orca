import { BOT_ITEM_STATUSES, isOpenBotItemStatus } from '../../shared/bots/bot-items'
import type { Automation } from '../../shared/automations/automation-definition'
import * as PrWatch from '../../shared/automations/automation-pr-watch'
import type { AutomationService } from '../automations/automation-service'
import { ghExecFileAsync } from '../git/command-runner/hosted-cli/gh-exec-file'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BotPrWatchService } from './bot-pr-watch-service'

const boundServices = new WeakMap<AutomationService, BotPrWatchService>()
const OPEN_STATUSES = BOT_ITEM_STATUSES.filter(isOpenBotItemStatus)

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
    fetchPrDraft: async (pr) => {
      const [repo, num] = pr.split('#')
      const res = num
        ? await ghExecFileAsync(['api', `repos/${repo}/pulls/${num}`, '--jq', '.draft'], {
            timeout: 5_000
          })
        : null
      return res?.stdout.trim() === 'true' ? true : res?.stdout.trim() === 'false' ? false : null
    },
    createAutomation: (i) => runtime.createAutomation(i),
    updateAutomation: (id, u) => runtime.updateAutomation(id, u),
    deleteAutomation: (id) => runtime.deleteAutomation(id),
    handOffItem: async (uid, comment) => {
      const items = runtime.botItems.openedStore()
      const item = items ? await items.get(uid) : null
      if (items && item && isOpenBotItemStatus(item.status)) {
        const actor = { kind: 'bot' as const, botId: item.ownerBotId, chatId: item.chatId }
        await items.set(item.uid, { status: 'needs_you', comment }, actor)
        runtime.botItems.changed([item])
      }
    },
    inAutomationLane: (id, op) => service.runInAutomationLane(id, op)
  })
  boundServices.set(service, prWatch)
  let stopped = false
  let draining = false
  let index: { byBotPr: Map<string, Automation>; byItem: Map<string, Automation[]> } | null = null
  const pendingUids = new Set<string>()
  const pendingBulk = new Set<string>()
  const isBusy = (id: string) =>
    store.listAutomationRuns(id).some((r) => r.status === 'pending' || r.status === 'dispatching')
  const loadIndex = async () => {
    if (index) {
      return index
    }
    const byBotPr = new Map<string, Automation>()
    const byItem = new Map<string, Automation[]>()
    for (const w of store.listAutomations()) {
      const subj = w.bot ? PrWatch.watchedPrSubject(w) : null
      if (!subj || !w.bot) {
        continue
      }
      if (w.prWatch?.terminal && !isBusy(w.id)) {
        await runtime.deleteAutomation(w.id).catch(() => undefined)
        continue
      }
      byBotPr.set(`${w.bot.botId}:${subj}`, w)
      const uid = w.prWatch?.itemUid
      if (uid) {
        byItem.set(uid, [...(byItem.get(uid) ?? []), w])
      }
    }
    return (index = { byBotPr, byItem })
  }
  const syncBatch = async (uids: readonly string[], bulkBots: readonly string[]) => {
    const items = runtime.botItems.openedStore()
    if (!items || stopped) {
      return
    }
    const idx = await loadIndex()
    const allUids = new Set(uids)
    for (const [uid, ws] of idx.byItem) {
      if (ws.some((w) => bulkBots.includes(w.bot!.botId))) {
        allUids.add(uid)
      }
    }
    for (const botId of bulkBots) {
      const res = await items.list({ botId, statuses: OPEN_STATUSES, limit: 200 }).catch(() => null)
      res?.items.forEach((i) => allUids.add(i.uid))
    }
    for (const uid of allUids) {
      if (stopped) {
        return
      }
      try {
        const item = await items.get(uid)
        const owned = (idx.byItem.get(uid) ?? []).filter((w) => !w.prWatch?.terminal)
        const ids = owned.map((w) => w.id)
        if (!item) {
          continue
        }
        if (!isOpenBotItemStatus(item.status)) {
          if (ids.length > 0) {
            await prWatch.onItemClosed(uid, ids)
            index = null
          }
          continue
        }
        for (const link of await items.links(uid)) {
          const pr = link.kind === 'pr' ? PrWatch.normalizePrWatchSubject(link.ref) : null
          const key = pr ? `${item.ownerBotId}:${pr}` : null
          if (pr && key && !idx.byBotPr.has(key)) {
            const created = await prWatch.armForItemLink(item, pr)
            if (created) {
              idx.byBotPr.set(key, created)
              idx.byItem.set(uid, [...(idx.byItem.get(uid) ?? []), created])
            }
          }
        }
        const minSeen = owned.length
          ? Math.min(...owned.map((w) => w.prWatch?.lastOwnerEventId ?? 0))
          : Infinity
        if (item.lastEventId <= minSeen) {
          continue
        }
        const evs = await items.eventsBefore(uid, 0, 20)
        const ownerEv = evs.toReversed().find((e) => e.actor.kind === 'owner' && e.id > minSeen)
        if (ownerEv) {
          await prWatch.onOwnerActivity(uid, ownerEv.id, ids)
          index = null
        }
      } catch (err: unknown) {
        console.warn('[bots] pr-watch item sync failed for item', uid, err)
      }
    }
  }
  const drain = (target: Set<string>, values: Iterable<string>) => {
    for (const v of values) {
      target.add(v)
    }
    if (draining || stopped) {
      return
    }
    draining = true
    void (async () => {
      try {
        while (!stopped && (pendingUids.size > 0 || pendingBulk.size > 0)) {
          const [uids, bulk] = [[...pendingUids], [...pendingBulk]]
          pendingUids.clear()
          pendingBulk.clear()
          await syncBatch(uids, bulk)
        }
      } catch (err: unknown) {
        console.warn('[bots] pr-watch item sync failed', err)
      } finally {
        draining = false
      }
    })()
  }
  const unsub = runtime.onClientEvent(
    (e) => {
      if (stopped) {
        return
      }
      if (e.type === 'automationsChanged') {
        index = null
      } else if (e.type === 'botsChanged' && (!e.kinds || e.kinds.includes('items'))) {
        const vals = e.itemUids
          ? Object.values(e.itemUids).flat()
          : (e.kindBots?.items ?? e.botIds ?? [])
        drain(e.itemUids ? pendingUids : pendingBulk, vals)
      }
    },
    { consumesTerminalSideEffects: false }
  )
  queueMicrotask(() => {
    if (!stopped && runtime.bots.enabled() && runtime.botItems.openedStore()) {
      drain(
        pendingBulk,
        runtime.bots
          .list()
          .filter((b) => b.github)
          .map((b) => b.id)
      )
    }
  })
  service.prWatch = {
    admit: (a, e) => prWatch.admitEvent(a, e),
    remove: (id) => runtime.deleteAutomation(id),
    dispose: () => {
      stopped = true
      index = null
      pendingUids.clear()
      pendingBulk.clear()
      unsub()
    }
  }
  return prWatch
}
