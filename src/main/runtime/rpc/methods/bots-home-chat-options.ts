import { isAgentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { BotChatOptions } from '../../../../shared/rpc-contract/bots-params'
import { botHome } from '../../../../shared/bots/bot-home-of'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { botChatTakingMailNow } from './bots-chat-reach'
import {
  ensureStructuredHostInstalled,
  requireStructuredSessionHost
} from './structured-sessions/creation/structured-agent-session-gate'

export const BOT_HOME_CHAT_OPTIONS_METHOD = defineMethod({
  name: 'bots.chat.options',
  ...notShared('workspace'),
  params: BotChatOptions,
  handler: async (params, context) => {
    const { runtime } = context
    runtime.bots.assertEnabled()
    const caller = sessionCallerOf(context.orchestrationCaller)?.sessionId
    if (params.callerSessionId !== undefined && params.callerSessionId !== caller) {
      throw new InvalidArgumentError('Orca cannot verify the claimed agent session on this host.')
    }
    const bots = runtime.bots.list()
    const exactId = bots.find((bot) => bot.id === params.bot)
    const matches = exactId
      ? [exactId]
      : bots.filter((bot) => bot.name.toLowerCase() === params.bot.toLowerCase())
    if (matches.length > 1) {
      throw new InvalidArgumentError(
        `More than one bot is named ${params.bot}. Use its bot id: ${matches.map((bot) => bot.id).join(', ')}.`
      )
    }
    const bot = matches[0]
    if (!bot) {
      throw new InvalidArgumentError(`No bot named ${params.bot}.`)
    }

    await ensureStructuredHostInstalled(context)
    const rootOf = createChatOrcaSessionIdResolver()
    const currentHome = (): string | undefined => {
      const current = runtime.bots.list().find((entry) => entry.id === bot.id)
      const home = current && botHome(current, 'owner')
      return home ? botChatTakingMailNow(runtime, current, rootOf(home))?.sessionId : undefined
    }
    const sessionId = currentHome()
    if (!sessionId) {
      throw new InvalidArgumentError(`${bot.name} has no available owner Home Chat.`)
    }
    if (caller !== undefined && caller !== sessionId) {
      throw new InvalidArgumentError(
        'From an agent session, only the bot’s own owner Home Chat can access these options.'
      )
    }

    const host = requireStructuredSessionHost(context, sessionId)
    const options = await host.mutations
      .configureModel({
        sessionId,
        model: params.model,
        effort: params.effort,
        assertTarget: () => {
          runtime.bots.assertEnabled()
          if (currentHome() !== sessionId) {
            throw new InvalidArgumentError(
              `${bot.name}'s Home Chat changed. Run the command again.`
            )
          }
        }
      })
      .catch((error: unknown) => {
        if (
          isAgentSessionRefusalError(error) &&
          error.refusal.code === 'agent_session_operation_invalid'
        ) {
          throw new InvalidArgumentError(error.refusal.message)
        }
        throw error
      })
    return { bot: bot.name, botId: bot.id, sessionId, ...options }
  }
})
