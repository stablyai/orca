// This runtime's Composio pieces (apps, setup cards, events), made on first use, and the bot an RPC call is for.
import { randomUUID } from 'node:crypto'
import { composioSetupCardBody } from '../../../../shared/composio/composio-setup-card'
import { botOfCaller } from '../../../bots/bot-of-caller'
import { noteInChat, writeInChat } from '../../../bots/bot-chat-status-line'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { ComposioBots } from '../../../composio/composio-bots'
import {
  clearComposioKey,
  readComposioKey,
  saveComposioKey
} from '../../../composio/composio-key-store'
import { ComposioSetup } from '../../../composio/composio-setup'
import { ComposioEvents } from '../../../composio/composio-events'
import { createComposioIngress, webhookAgentOf, webhooksOf } from './bots-composio-ingress'
import { composioSetupChatDeps } from './bots-setup-home'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { InvalidArgumentError, type RpcContext } from '../core'
import { botToolsHome } from './bots-tools-home'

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
      cliOf: async (botId) => botToolsHome(runtime, botOf(runtime, botId)),
      botIds: () => runtime.bots.list().map((bot) => bot.id),
      botExists: (botId) => runtime.bots.list().some((bot) => bot.id === botId),
      nameOf: (botId) => runtime.bots.list().find((bot) => bot.id === botId)?.name ?? botId,
      onChange: () => runtime.notifyBotsChanged({ kinds: ['settings'] }),
      onProjectRekeyed: (from, to) => events.rekeyed(from, to),
      onConnectEnded: (botId, app, connection, card) => {
        if (card) {
          void setup
            .connectEnded(botId, { slug: app, name: card.name }, connection, card.reason)
            .catch((error: unknown) => console.warn('[composio] setup card update failed', error))
        }
      }
    })
    const setup = new ComposioSetup(bots, {
      botName: (botId) => botOf(runtime, botId).name,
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
      createIngress: (botId) => createComposioIngress(runtime, botOf(runtime, botId)),
      automations: () => webhooksOf(runtime).automations(),
      deleteAutomation: async (id) => {
        await runtime.deleteAutomation(id)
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

function botOf(runtime: OrcaRuntimeService, botId: string) {
  const bot = runtime.bots.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new InvalidArgumentError('bot_not_found')
  }
  return bot
}

export function composio(context: RpcContext, botId?: string): ComposioBots {
  context.runtime.bots.assertEnabled()
  if (botId) {
    botOf(context.runtime, botId)
  }
  return composioBotsOf(context.runtime)
}

/** The bot a setup card is for: the chat the command ran from, or the bot named. */
export function setupBot(
  params: { callerSessionId?: string; botId?: string },
  context: RpcContext
) {
  const { runtime } = context
  runtime.bots.assertEnabled()
  const bot = botOfCaller(runtime, params.callerSessionId, context.pairedDeviceId)
  if (bot) {
    if (params.callerSessionId && runtime.lookAround.botOfLook(params.callerSessionId)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    return bot
  }
  if (!params.botId) {
    throw new InvalidArgumentError("Run this from a bot's chat, or name the bot.")
  }
  return botOf(runtime, params.botId)
}
