import { readDingTalkCliStatus, listDingTalkCalendars } from '../../../bots/bot-dingtalk-cli'
import { botOfToken } from '../../../bots/bot-of-caller'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import {
  BotDingTalkAccess,
  BotDingTalkCalendars,
  BotDingTalkStatus
} from '../../../../shared/rpc-contract/bots-dingtalk-params'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'
import { targetBot } from './bots-tools-target'
import { readBotWriteTurn } from './bot-write-turn'

function requireLocalDingTalk(context: RpcContext, kind: 'desktop' | 'local-cli'): void {
  if (
    context.caller?.kind !== kind ||
    context.pairedDeviceId !== undefined ||
    context.runtime.servesWithoutWindow()
  ) {
    throw new InvalidArgumentError('DingTalk CLI is available in local Orca desktop bots.')
  }
}

export const BOT_DINGTALK_METHODS = [
  defineMethod({
    name: 'bots.dingtalk.status',
    permission: 'workspace',
    share: 'not-shared',
    params: BotDingTalkStatus,
    handler: (params, context) => {
      requireLocalDingTalk(context, 'desktop')
      targetBot(params, context)
      return readDingTalkCliStatus(context.signal)
    }
  }),
  defineMethod({
    name: 'bots.dingtalk.setAccess',
    permission: 'workspace',
    share: 'not-shared',
    params: BotDingTalkAccess,
    handler: async ({ botId, enabled }, context) => {
      requireLocalDingTalk(context, 'desktop')
      const bot = targetBot({ botId }, context)
      if (enabled && (await readDingTalkCliStatus(context.signal)) !== 'ready') {
        throw new InvalidArgumentError('Check the DingTalk CLI status before connecting.')
      }
      await context.runtime.bots.update(bot.id, { dingtalk: enabled ? true : undefined })
      return { enabled }
    }
  }),
  defineMethod({
    name: 'bots.dingtalk.calendars',
    permission: 'workspace',
    share: 'not-shared',
    params: BotDingTalkCalendars,
    handler: async ({ botToken, callerSessionId }, context) => {
      requireLocalDingTalk(context, 'local-cli')
      const caller = botOfToken(context.runtime, botToken, undefined)
      // The owner turn is read from the session the host verified; a caller-chosen id could name
      // another chat of the same bot.
      const sessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId ?? undefined
      if (
        caller.kind !== 'bot' ||
        caller.bot.dingtalk !== true ||
        !sessionId ||
        (callerSessionId !== undefined && callerSessionId !== sessionId) ||
        botOfSession(context.runtime.bots, sessionId)?.id !== caller.bot.id
      ) {
        throw new InvalidArgumentError('Ask your owner to add DingTalk CLI in Connectors.')
      }
      const request = await readBotWriteTurn(context.runtime, sessionId, undefined)
      if (!request || request.inConversation || !request.turn.typedByOwner) {
        throw new InvalidArgumentError('Your owner can ask for DingTalk calendars in Orca desktop.')
      }
      const current = botOfToken(context.runtime, botToken, undefined)
      if (
        current.kind !== 'bot' ||
        current.bot.dingtalk !== true ||
        current.bot.id !== caller.bot.id
      ) {
        throw new InvalidArgumentError('DingTalk CLI access is unavailable for this bot.')
      }
      return { calendars: await listDingTalkCalendars(context.signal) }
    }
  })
] as const
