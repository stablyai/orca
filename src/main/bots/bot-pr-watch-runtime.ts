import { isOpenBotItemStatus } from '../../shared/bots/bot-items'
import type { AutomationService } from '../automations/automation-service'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BotPrWatchService } from './bot-pr-watch-service'

const runtimeServices = new WeakMap<OrcaRuntimeService, BotPrWatchService>()

/** Binds persistent bot PR watching to the runtime scheduler and bot item lifecycle. */
export function bindBotPrWatchToAutomations(
  service: AutomationService,
  store: Store,
  runtime: OrcaRuntimeService
): BotPrWatchService {
  const existing = runtimeServices.get(runtime)
  if (existing) {
    return existing
  }
  const prWatch = new BotPrWatchService({
    bots: () => (runtime.bots.enabled() ? runtime.bots.list() : []),
    automations: () => store.listAutomations(),
    settings: () => store.getSettings(),
    githubCache: () => store.getGitHubCache() ?? { pr: {}, issue: {} },
    createAutomation: (input) => runtime.createAutomation(input),
    updateAutomation: (id, updates) => runtime.updateAutomation(id, updates),
    deleteAutomation: (id) => runtime.deleteAutomation(id),
    runForEvent: (id, event) => runtime.runAutomationForEvent(id, event),
    handOffItem: async (itemUid, comment) => {
      const items = runtime.botItems.openedStore()
      const item = items ? await items.get(itemUid) : null
      if (!items || !item || !isOpenBotItemStatus(item.status)) {
        return
      }
      await items.set(
        item.uid,
        { status: 'needs_you', comment },
        { kind: 'bot', botId: item.ownerBotId, chatId: item.chatId }
      )
      runtime.botItems.changed([item])
    },
    inAutomationLane: (id, op) => service.runInAutomationLane(id, op)
  })
  runtimeServices.set(runtime, prWatch)
  service.prWatch = {
    admit: (automation, event) => prWatch.admitEvent(automation, event),
    remove: (automationId) => runtime.deleteAutomation(automationId)
  }
  const priorTick = service.onTick
  service.onTick = () => {
    priorTick?.()
    void prWatch
      .tickNoCiFallback()
      .catch((err: unknown) => console.warn('[bots] pr-watch fallback tick failed', err))
  }
  const lastOwnerEvent = new Map<string, number>()
  runtime.onClientEvent(
    (event) => {
      const uids =
        event.type === 'botsChanged' && event.itemUids
          ? [...new Set(Object.values(event.itemUids).flat())]
          : []
      if (uids.length > 0) {
        void syncChangedItems(runtime, prWatch, lastOwnerEvent, uids).catch((err: unknown) =>
          console.warn('[bots] pr-watch item sync failed', err)
        )
      }
    },
    { consumesTerminalSideEffects: false }
  )
  return prWatch
}

async function syncChangedItems(
  runtime: OrcaRuntimeService,
  prWatch: BotPrWatchService,
  lastOwnerEvent: Map<string, number>,
  uids: readonly string[]
): Promise<void> {
  const itemsStore = runtime.botItems.openedStore()
  if (!itemsStore) {
    return
  }
  for (const uid of uids) {
    const item = await itemsStore.get(uid)
    if (!item) {
      continue
    }
    if (!isOpenBotItemStatus(item.status)) {
      lastOwnerEvent.delete(item.uid)
      await prWatch.onItemClosed(item.uid)
      continue
    }
    for (const link of await itemsStore.links(item.uid)) {
      if (link.kind === 'pr') {
        await prWatch.armForItemLink(item, link.ref)
      }
    }
    // Reset inactivity and retry caps strictly on new owner events, never on bot writes.
    const events = await itemsStore.events(item.uid, Math.max(0, item.lastEventId - 1), 5)
    const ownerEv = events.find((e) => e.id === item.lastEventId && e.actor.kind === 'owner')
    if (ownerEv && lastOwnerEvent.get(item.uid) !== ownerEv.id) {
      lastOwnerEvent.set(item.uid, ownerEv.id)
      await prWatch.onOwnerActivity(item.uid)
    }
  }
}
