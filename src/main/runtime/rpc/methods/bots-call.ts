// `orca bot call`: a bot's chat rings its owner here (and on their phone); Accept opens that chat.
import { randomUUID } from 'node:crypto'
import { BotCall, BotCallAnswer } from '../../../../shared/rpc-contract/bots-params'
import {
  BOT_CALL_ENDED_CHANNEL,
  BOT_INCOMING_CALL_CHANNEL,
  type BotIncomingCall
} from '../../../../shared/bots/bot-voice-call'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { botCallRinger } from '../../../bots/bot-voice-call-ringer'
import { startBotCallInChatWindow } from '../../../bots/bot-call-start-window'
import { botOwnerNoticeText } from '../../../bots/bot-owner-notice-copy'
import { showBotSessionTab } from '../../../bots/bot-session-tab-show'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { agentLaunchMovesHostWindow } from './agent-launch/agent-launch-tab-publication'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import { defineMethod, InvalidArgumentError, notShared } from '../core'

const NOT_FROM_A_BOT_CHAT = "Run orca bot call from the bot's chat."

const BOT_CALL_METHOD = defineMethod({
  name: 'bots.call',
  ...notShared('workspace'),
  params: BotCall,
  handler: async (params, context) => {
    const { runtime } = context
    runtime.bots.assertEnabled()
    // Only a bot's own chat rings, and only its owner. The chat is the session the host verified
    // for this request (SESSION_CALLER_METHODS), never one the request names.
    const caller = sessionCallerOf(context.orchestrationCaller)?.sessionId
    if (!caller || (params.callerSessionId !== undefined && params.callerSessionId !== caller)) {
      throw new InvalidArgumentError(NOT_FROM_A_BOT_CHAT)
    }
    if (runtime.lookAround?.botOfLook(caller)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    const bot = botOfSession(runtime.bots, caller)
    if (!bot) {
      throw new InvalidArgumentError(NOT_FROM_A_BOT_CHAT)
    }
    if (bot.paused) {
      throw new InvalidArgumentError(`${bot.name} is paused.`)
    }
    const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
    const notifications = runtime.requireStore().getSettings().notifications
    if (notifications?.enabled === false || runtime.isWorkspaceNotificationMuted(worktreeId)) {
      return { outcome: 'muted' as const }
    }
    if (!botCallRinger.reserve(bot.id, Date.now())) {
      throw new InvalidArgumentError(
        `${bot.name} rang less than a minute ago. Wait before calling again.`
      )
    }
    const call: BotIncomingCall = {
      callId: randomUUID(),
      botId: bot.id,
      botName: bot.name,
      botAvatar: bot.avatar,
      sessionId: caller,
      ...(params.message ? { message: params.message } : {})
    }
    const surface = getRuntimeDesktopSurface()
    const answered = botCallRinger
      .ring({
        callId: call.callId,
        botId: bot.id,
        sessionId: caller,
        ...(params.message ? { message: params.message } : {})
      })
      .then((outcome) => {
        surface.sendToRenderers?.(BOT_CALL_ENDED_CHANNEL, { callId: call.callId })
        return outcome
      })
    runtime.dispatchOwnerNotice(
      {
        id: `bot-call:${call.callId}`,
        title: botOwnerNoticeText('calling', { bot: bot.name }),
        body: params.message ?? '',
        worktreeId,
        paneKey: chatPaneKey(caller)
      },
      notifications
    )
    surface.sendToRenderers?.(BOT_INCOMING_CALL_CHANNEL, call)
    return { outcome: params.wait === false ? ('ringing' as const) : await answered }
  }
})

const BOT_CALL_ANSWER_METHOD = defineMethod({
  name: 'bots.call.answer',
  ...notShared('workspace'),
  params: BotCallAnswer,
  handler: async ({ callId, outcome }, context) => {
    const { runtime } = context
    const call = botCallRinger.answer(callId, outcome)
    if (!call || outcome !== 'accepted') {
      return { sessionId: null }
    }
    const bot = runtime.bots.list().find((entry) => entry.id === call.botId)
    if (!bot) {
      return { sessionId: null }
    }
    const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
    await showBotSessionTab(runtime, bot, call.sessionId, { activate: true })
    if (agentLaunchMovesHostWindow(context)) {
      runtime.focusLaunchedChatInHostWindow(worktreeId, call.sessionId)
    }
    startBotCallInChatWindow(runtime, worktreeId, {
      sessionId: call.sessionId,
      ...(call.message ? { greeting: call.message } : {})
    })
    return { sessionId: call.sessionId }
  }
})

export const BOT_CALL_METHODS = [BOT_CALL_METHOD, BOT_CALL_ANSWER_METHOD]
