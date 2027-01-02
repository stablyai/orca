import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
// `bots.composio.*`: a bot's Composio apps. Orca reads the app list and the bot's sign-ins with the
// owner's key on the bot's host; the key itself is set only from a person's Orca (the owner's or a
// teammate's on a shared bot), never by a bot.
import { randomUUID } from 'node:crypto'
import { composioSetupCardBody } from '#shared/composio/composio-setup-card'
import { composioAppName } from '#shared/composio/composio-curated-apps'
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
} from '#shared/rpc-contract/bots-composio-params'
import { botOfCaller } from '../../../../../bots/access/bot-of-caller'
import { noteInChat, writeInChat } from '../../../../../bots/chats/bot-chat-status-line'
import { LOOK_AROUND_REFUSAL } from '../../../../../bots/bot-look-around-policy'
import { ComposioBots } from '../../../../../composio/composio-bots'
import {
  clearComposioKey,
  readComposioKey,
  saveComposioKey
} from '../../../../../composio/composio-key-store'
import { ComposioSetup } from '../../../../../composio/composio-setup'
import { ComposioEvents } from '../../../../../composio/composio-events'
import { createComposioIngress, webhookAgentOf, webhooksOf } from './composio-ingress'
import {
  callerSetupHome,
  composioPresserHome,
  composioSetupChatDeps,
  startComposioSetupHome
} from '../chats/setup-home'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  InvalidArgumentError,
  notShared,
  defineMethod,
  sharedByBot,
  type RpcContext
} from '../../../core'
import { botById } from '../access/caller-bot'
import { ownerOnly } from '../access/caller-gates'
import { botToolsHome } from '../tools/bots-tools'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'
import { endSignInWithAccess } from '../../../../../bots/team-share/bot-share-chats'

const instances = new WeakMap<
  OrcaRuntimeService,
  { bots: ComposioBots; setup: ComposioSetup; events: ComposioEvents }
>()

/** This runtime's Composio pieces, made on first use. */
export function instanceOf(runtime: OrcaRuntimeService) {
  let instance = instances.get(runtime)
  if (!instance) {
    const bots: ComposioBots = new ComposioBots({
      keys: { read: readComposioKey, save: saveComposioKey, clear: clearComposioKey },
      cliOf: async (botId) => botToolsHome(runtime, botById({ runtime }, botId)),
      botIds: () => runtime.parts.bots.records.list().map((bot) => bot.id),
      botExists: (botId) => runtime.parts.bots.records.list().some((bot) => bot.id === botId),
      nameOf: (botId) =>
        runtime.parts.bots.records.list().find((bot) => bot.id === botId)?.name ?? botId,
      onChange: () => runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] }),
      onProjectRekeyed: (from, to) => events.rekeyed(from, to),
      onConnectEnded: (botId, app, connection, card, by) => {
        if (card) {
          void setup
            .in(by)
            .connectEnded(botId, { slug: app, name: card.name }, connection, card.reason)
            .catch((error: unknown) => console.warn('[composio] setup card update failed', error))
        }
      }
    })
    const setup = new ComposioSetup(bots, {
      botName: (botId) => botById({ runtime }, botId).name,
      ...composioSetupChatDeps(runtime),
      write: (sessionId, item) =>
        typeof item === 'string'
          ? noteInChat(sessionId, item)
          : writeInChat(sessionId, composioSetupCardBody(item), 'composio-setup')
    })
    const events = new ComposioEvents(bots, {
      botOf: (hookId) => webhookAgentOf(runtime, hookId),
      // Status runs on every bots change, so it reads the address without revealing the key.
      base: async (hookId) => (await webhooksOf(runtime).card(hookId)).url,
      url: async (hookId) => (await webhooksOf(runtime).reveal(hookId)).url,
      setSecret: async (hookId, secret) => {
        await webhooksOf(runtime).setSecret({
          hookId,
          operationId: randomUUID(),
          adapter: 'standard',
          secret
        })
      },
      createIngress: (botId) => createComposioIngress(runtime, botById({ runtime }, botId)),
      automations: () => webhooksOf(runtime).automations(),
      deleteAutomation: async (id) => {
        await runtime.parts.commands.automations.delete(id)
      }
    })
    instance = { bots, setup, events }
    instances.set(runtime, instance)
    // Bots deleted while the key was unusable, from an earlier run.
    void bots.drainCleanup()
  }
  return instance
}

/** This runtime's Composio apps, made on first use. */
export function composioBotsOf(runtime: OrcaRuntimeService): ComposioBots {
  return instanceOf(runtime).bots
}

/** In the events lane, so none of its triggers is made meanwhile. */
export async function signBotOutOfComposio(runtime: OrcaRuntimeService, botId: string) {
  const { bots, events } = instanceOf(runtime)
  await events.exclusive(() => bots.signOutBot(botId))
}

export function composio(context: RpcContext, botId?: string): ComposioBots {
  context.runtime.parts.bots.records.assertEnabled()
  if (botId) {
    botById(context, botId)
  }
  return composioBotsOf(context.runtime)
}

/** The bot a setup card is for: the chat the command ran from, or the bot named. */
export function setupBot(
  params: { callerSessionId?: string; botId?: string },
  context: RpcContext
) {
  const { runtime } = context
  runtime.parts.bots.records.assertEnabled()
  const bot = botOfCaller(runtime, params.callerSessionId, context.pairedDeviceId)
  if (bot) {
    if (params.callerSessionId && runtime.parts.bots.lookAround.botOfLook(params.callerSessionId)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    return bot
  }
  if (!params.botId) {
    throw new InvalidArgumentError("Run this from a bot's chat, or name the bot.")
  }
  return botById({ runtime }, params.botId)
}

export const BOT_COMPOSIO_METHODS = [
  defineMethod({
    name: 'bots.composio.status',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: ComposioBot,
    handler: async ({ botId }, context) => {
      const status = await composio(context, botId).status(botId)
      return botShareScopedView(context)?.['bots.composio.status'](status) ?? status
    }
  }),
  defineMethod({
    name: 'bots.composio.setKey',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: ComposioSetKey,
    handler: async ({ key, botId, app }, context) => {
      // The key goes from the owner's dialog to this host; a bot never handles it.
      ownerOnly(context, 'Your owner adds the Composio key in Orca.')
      const bots = composio(context, botId)
      const home = botId ? await composioPresserHome(context, botId) : null
      // In the events lane, so no events setup or upkeep is part way through on the old key.
      await instanceOf(context.runtime).events.exclusive(() => bots.setKey(key))
      if (botId) {
        await instanceOf(context.runtime).setup.in(home).keyAdded(botId, app)
      }
      return { key: await composioBotsOf(context.runtime).keyState() }
    }
  }),
  defineMethod({
    name: 'bots.composio.key',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: null,
    handler: async (_params, context) => ({
      ...(await composio(context).key()),
      events: await instanceOf(context.runtime).events.eventsPlace()
    })
  }),
  defineMethod({
    name: 'bots.composio.removeKey',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: ComposioRemoveKey,
    handler: async (params, context) => {
      ownerOnly(context, 'Your owner removes the Composio key in Orca.')
      const bots = composio(context)
      const { events } = instanceOf(context.runtime)
      await events.exclusive(async () => {
        if (params?.alsoEvents) {
          // While the key still works.
          await events.turnOffNow(context.runtime.parts.bots.records.list().map((bot) => bot.id))
        }
        await bots.removeKey()
      })
      return { key: await composioBotsOf(context.runtime).keyState() }
    }
  }),
  defineMethod({
    name: 'bots.composio.checkLimit',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: null,
    handler: async (_params, context) => {
      await composio(context).checkLimit()
      return { limited: false }
    }
  }),
  defineMethod({
    name: 'bots.composio.apps',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ComposioApps,
    handler: ({ botId, search, cursor }, context) =>
      composio(context, botId).apps({ search, cursor })
  }),
  defineMethod({
    name: 'bots.composio.app',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ComposioApp,
    handler: ({ botId, app }, context) => composio(context, botId).app(app)
  }),
  defineMethod({
    name: 'bots.composio.connections',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: ComposioBot,
    handler: async ({ botId }, context) => {
      const connections = await composio(context, botId).connections(botId)
      return botShareScopedView(context)?.['bots.composio.connections'](connections) ?? connections
    }
  }),
  defineMethod({
    name: 'bots.composio.connect',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ComposioConnect,
    handler: async ({ botId, app, card }, context) => {
      const bots = composio(context, botId)
      // From a card, its answer needs a Home; from Connectors, there is none.
      const by = card ? await composioPresserHome(context, botId) : callerSetupHome(context, botId)
      if (card) {
        instanceOf(context.runtime).setup.in(by).forgetCard(botId, app)
      }
      const connect = await bots.connect(botId, app, by, card)
      endSignInWithAccess(context, {
        isOpen: () => bots.isConnecting(botId, app, connect.url),
        end: () => bots.cancelConnect(botId, app, by)
      })
      return connect
    }
  }),
  defineMethod({
    name: 'bots.composio.cancelConnect',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ComposioApp,
    handler: ({ botId, app }, context) => {
      composio(context, botId).cancelConnect(botId, app, callerSetupHome(context, botId))
      return { cancelled: app }
    }
  }),
  defineMethod({
    name: 'bots.composio.disconnect',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ComposioDisconnect,
    handler: async ({ botId, accountId }, context) => {
      await composio(context, botId).disconnect(botId, accountId)
      return { disconnected: accountId }
    }
  }),
  defineMethod({
    name: 'bots.composio.add',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ComposioBot,
    handler: async ({ botId }, context) => {
      await composio(context, botId).ensureTool(botId)
      return { added: true }
    }
  }),
  defineMethod({
    name: 'bots.composio.remove',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ComposioBot,
    handler: async ({ botId }, context) => {
      await composio(context, botId).removeFromBot(botId)
      return { removed: true }
    }
  }),
  defineMethod({
    name: 'bots.composio.startSetup',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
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
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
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
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ComposioKeyDeclined,
    handler: async ({ botId }, context) => {
      ownerOnly(context, 'Only your owner answers setup cards, in Orca.')
      composio(context, botId)
      const home = await composioPresserHome(context, botId)
      await instanceOf(context.runtime).setup.in(home).keyDeclined(botId)
      return { declined: true }
    }
  })
]
