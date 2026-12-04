// Host wiring for BotPrWatchRuntime against OrcaRuntimeService, Store, and ConnectorCloud.
import { isOpenBotItemStatus } from '../../shared/bots/bot-items'
import type { ConnectorCloudFeature } from '../../shared/connectors/connector-cloud-contract'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runtimeBotAutomationSessions } from './bot-automation-sessions'
import { fetchGitHubPrMeta } from './bot-pr-watch-delivery'
import { BotPrWatchRuntime } from './bot-pr-watch-runtime'

const GH2: ConnectorCloudFeature = 'triggers.github2'

export function createRuntimeBotPrWatch(
  runtime: OrcaRuntimeService,
  store: Store
): BotPrWatchRuntime {
  const sessions = runtimeBotAutomationSessions(runtime, { refuseDuringShutdown: true })
  const prWatch = new BotPrWatchRuntime({
    bots: () => runtime.bots.list(),
    botsEnabled: () => runtime.bots.enabled(),
    automations: () => store.listAutomations(),
    settings: () => store.getSettings(),
    githubCache: () => store.getGitHubCache() ?? { pr: {}, issue: {} },
    existingStore: () => runtime.botItems.existingStore(false),
    includeGitHub2: () => runtime.getConnectorCloud()?.cloudFeatures()?.has(GH2) === true,
    fetchPrMeta: fetchGitHubPrMeta,
    wakeBot: async (bot, chatId, text) => (
      await sessions.sendToBotChat(bot, chatId, text, undefined, true),
      true
    ),
    handOffItem: async (itemUid, comment) => {
      const items = runtime.botItems.openedStore() ?? (await runtime.botItems.existingStore(false))
      const item = items ? await items.get(itemUid) : null
      if (items && item && isOpenBotItemStatus(item.status)) {
        const actor = { kind: 'bot' as const, botId: item.ownerBotId, chatId: item.chatId }
        await items.set(item.uid, { status: 'needs_you', comment }, actor)
        runtime.botItems.changed([item])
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
    store.onSettingsChanged((u) => {
      if ('prWatch' in u || 'botsEnabled' in u || 'prBotAuthorOverrides' in u) {
        prWatch.onBotsOrSettingsChanged()
      }
    })
  ]
  const stop = prWatch.dispose.bind(prWatch)
  prWatch.dispose = () => (unsubs.splice(0).forEach((u) => u()), stop())
  return prWatch
}
