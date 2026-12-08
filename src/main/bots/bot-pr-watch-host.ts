// Host wiring for BotPrWatchRuntime against OrcaRuntimeService, Store, and ConnectorCloud.
import { isOpenBotItemStatus } from '../../shared/bots/bot-items'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runtimeBotAutomationSessions } from './bot-automation-sessions'
import { fetchGitHubPrMeta } from './bot-pr-watch-github'
import { BotPrWatchRuntime } from './bot-pr-watch-runtime'
const isChanged = (e: unknown) =>
  Boolean(e && typeof e === 'object' && 'code' in e && e.code === 'item_changed')
export function createRuntimeBotPrWatch(runtime: OrcaRuntimeService, store: Store) {
  const sessions = runtimeBotAutomationSessions(runtime, { refuseDuringShutdown: true })
  const prWatch = new BotPrWatchRuntime({
    bots: () => runtime.bots.list(),
    botsEnabled: () => runtime.bots.enabled(),
    automations: () => store.listAutomations(),
    settings: () => store.getSettings(),
    githubCache: () => store.getGitHubCache() ?? { pr: {}, issue: {} },
    existingStore: () => runtime.botItems.existingStore(false),
    includeGitHub2: () =>
      runtime.getConnectorCloud()?.cloudFeatures()?.has('triggers.github2') === true,
    fetchPrMeta: fetchGitHubPrMeta,
    wakeBot: async (bot, chatId, text, run) =>
      void (await sessions.sendToBotChat(bot, chatId, text, run, 'owner')),
    handOffItem: async (itemUid, comment) => {
      const items = runtime.botItems.openedStore() ?? (await runtime.botItems.existingStore(false))
      for (let i = 0; items && i < 2; i++) {
        const item = await items.get(itemUid)
        if (!item || !isOpenBotItemStatus(item.status)) {
          return
        }
        const actor = { kind: 'bot' as const, botId: item.ownerBotId, chatId: item.chatId },
          next = { status: 'needs_you' as const, comment, expectedVersion: item.version }
        try {
          await (item.status === 'needs_you'
            ? items.comment(item.uid, comment, actor)
            : items.set(item.uid, next, actor))
          return runtime.botItems.changed([item])
        } catch (err) {
          if (i > 0 || !isChanged(err)) {
            throw err
          }
        }
      }
    }
  })
  const unsubs = [
    runtime.onClientEvent(
      (e) =>
        e.type === 'automationsChanged'
          ? prWatch.onAutomationsChanged()
          : e.type === 'botsChanged' && (!e.kinds || e.kinds.includes('items'))
            ? prWatch.onItemsChanged(e)
            : undefined,
      { consumesTerminalSideEffects: false }
    ),
    runtime.onBotsWritten(() => prWatch.onBotsOrSettingsChanged()),
    store.onSettingsChanged((u) => void ('botsEnabled' in u && prWatch.onBotsOrSettingsChanged()))
  ]
  const stop = prWatch.dispose.bind(prWatch)
  return Object.assign(prWatch, { dispose: () => (unsubs.splice(0).forEach((u) => u()), stop()) })
}
