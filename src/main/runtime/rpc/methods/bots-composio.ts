import { botShareScopedView } from '../../../bots/team-share/bot-share-scoped-view'
// `bots.composio.*`: a bot's Composio apps. Orca reads the app list and the bot's sign-ins with the
// owner's key on the bot's host; the key itself is set only from a person's Orca (the owner's or a
// teammate's on a shared bot), never by a bot.
import { composioAppName } from '../../../../shared/composio/composio-curated-apps'
import {
  ComposioApp,
  ComposioApps,
  ComposioBot,
  ComposioConnect,
  ComposioDisconnect,
  ComposioKeyDeclined,
  ComposioRemoveKey,
  ComposioSetKey,
  ComposioSetupCard,
  ComposioStartSetup
} from '../../../../shared/rpc-contract/bots-composio-params'
import { requireSetupCaller, startComposioSetupHome } from './bots-setup-home'
import { notShared, defineMethod, sharedByBot } from '../core'
import { ownerOnly } from './bots-caller-gates'
import { composio, composioBotsOf, instanceOf, setupBot } from './bots-composio-instance'

export const BOT_COMPOSIO_METHODS = [
  defineMethod({
    name: 'bots.composio.status',
    ...sharedByBot('workspace'),
    params: ComposioBot,
    handler: async ({ botId }, context) => {
      const status = await composio(context, botId).status(botId)
      return botShareScopedView(context)?.['bots.composio.status'](status) ?? status
    }
  }),
  defineMethod({
    name: 'bots.composio.setKey',
    ...notShared('workspace'),
    params: ComposioSetKey,
    handler: async ({ key, botId, app }, context) => {
      // The key goes from the owner's dialog to this host; a bot never handles it.
      ownerOnly(context, 'Your owner adds the Composio key in Orca.')
      const bots = composio(context, botId)
      await requireSetupCaller(context, 'composio', botId)
      // In the events lane, so no events setup or upkeep is part way through on the old key.
      await instanceOf(context.runtime).events.exclusive(() => bots.setKey(key))
      if (botId) {
        await instanceOf(context.runtime).setup.keyAdded(botId, app)
      }
      return { key: await composioBotsOf(context.runtime).keyState() }
    }
  }),
  defineMethod({
    name: 'bots.composio.key',
    ...notShared('workspace'),
    params: null,
    handler: async (_params, context) => ({
      ...(await composio(context).key()),
      events: await instanceOf(context.runtime).events.eventsPlace()
    })
  }),
  defineMethod({
    name: 'bots.composio.removeKey',
    ...notShared('workspace'),
    params: ComposioRemoveKey,
    handler: async (params, context) => {
      ownerOnly(context, 'Your owner removes the Composio key in Orca.')
      const bots = composio(context)
      const { events } = instanceOf(context.runtime)
      await events.exclusive(async () => {
        if (params?.alsoEvents) {
          // While the key still works.
          await events.turnOffNow(context.runtime.bots.list().map((bot) => bot.id))
        }
        await bots.removeKey()
      })
      return { key: await composioBotsOf(context.runtime).keyState() }
    }
  }),
  defineMethod({
    name: 'bots.composio.checkLimit',
    ...notShared('workspace'),
    params: null,
    handler: async (_params, context) => {
      await composio(context).checkLimit()
      return { limited: false }
    }
  }),
  defineMethod({
    name: 'bots.composio.apps',
    ...sharedByBot('workspace'),
    params: ComposioApps,
    handler: ({ botId, search, cursor }, context) =>
      composio(context, botId).apps({ search, cursor })
  }),
  defineMethod({
    name: 'bots.composio.app',
    ...sharedByBot('workspace'),
    params: ComposioApp,
    handler: ({ botId, app }, context) => composio(context, botId).app(app)
  }),
  defineMethod({
    name: 'bots.composio.connections',
    ...sharedByBot('workspace'),
    params: ComposioBot,
    handler: async ({ botId }, context) => {
      const connections = await composio(context, botId).connections(botId)
      return botShareScopedView(context)?.['bots.composio.connections'](connections) ?? connections
    }
  }),
  defineMethod({
    name: 'bots.composio.connect',
    ...sharedByBot('workspace'),
    params: ComposioConnect,
    handler: async ({ botId, app, card }, context) => {
      // From a card, the setup's; from Connectors, none.
      await requireSetupCaller(context, 'composio', card && botId)
      return composio(context, botId).connect(botId, app, card ?? null)
    }
  }),
  defineMethod({
    name: 'bots.composio.cancelConnect',
    ...sharedByBot('workspace'),
    params: ComposioApp,
    handler: ({ botId, app }, context) => {
      composio(context, botId).cancelConnect(botId, app)
      return { cancelled: app }
    }
  }),
  defineMethod({
    name: 'bots.composio.disconnect',
    ...sharedByBot('workspace'),
    params: ComposioDisconnect,
    handler: async ({ botId, accountId }, context) => {
      await composio(context, botId).disconnect(botId, accountId)
      return { disconnected: accountId }
    }
  }),
  defineMethod({
    name: 'bots.composio.add',
    ...sharedByBot('workspace'),
    params: ComposioBot,
    handler: async ({ botId }, context) => {
      await composio(context, botId).ensureTool(botId)
      return { added: true }
    }
  }),
  defineMethod({
    name: 'bots.composio.remove',
    ...sharedByBot('workspace'),
    params: ComposioBot,
    handler: async ({ botId }, context) => {
      await composio(context, botId).removeFromBot(botId)
      return { removed: true }
    }
  }),
  defineMethod({
    name: 'bots.composio.startSetup',
    ...sharedByBot('workspace'),
    params: ComposioStartSetup,
    handler: async ({ botId, from, app }, context) => {
      ownerOnly(context, 'Your owner starts Composio setup from Orca.')
      composio(context, botId)
      await startComposioSetupHome(context, botId)
      await instanceOf(context.runtime).setup.start(botId, from, app)
      return { started: true }
    }
  }),
  defineMethod({
    name: 'bots.composio.setup',
    ...notShared('workspace'),
    params: ComposioSetupCard,
    handler: async (params, context) => {
      const bot = setupBot(params, context)
      await startComposioSetupHome(context, bot.id, params.callerSessionId)
      composio(context)
      const app = params.app
        ? { slug: params.app, name: params.name ?? composioAppName(params.app) }
        : undefined
      const { card, message } = await instanceOf(context.runtime).setup.card(bot.id, app)
      return { card: card?.card ?? null, message }
    }
  }),
  defineMethod({
    name: 'bots.composio.declineKey',
    ...sharedByBot('workspace'),
    params: ComposioKeyDeclined,
    handler: async ({ botId }, context) => {
      ownerOnly(context, 'Only your owner answers setup cards, in Orca.')
      composio(context, botId)
      await requireSetupCaller(context, 'composio', botId)
      await instanceOf(context.runtime).setup.keyDeclined(botId)
      return { declined: true }
    }
  })
]
