import { subscribeToIpc } from './subscribe-to-ipc'
import type { BotCallsApi } from './bot-calls-api'
import {
  BOT_CALL_ENDED_CHANNEL,
  BOT_CALL_START_CHANNEL,
  BOT_INCOMING_CALL_CHANNEL,
  type BotCallStart,
  type BotIncomingCall
} from '../../shared/bots/bot-voice-call'

export const botCallsApi = {
  onIncoming: (callback) =>
    subscribeToIpc(BOT_INCOMING_CALL_CHANNEL, (_event, call: BotIncomingCall) => callback(call)),
  onEnded: (callback) =>
    subscribeToIpc(BOT_CALL_ENDED_CHANNEL, (_event, ended: { callId: string }) =>
      callback(ended.callId)
    ),
  onStart: (callback) =>
    subscribeToIpc(BOT_CALL_START_CHANNEL, (_event, start: BotCallStart) => callback(start))
} satisfies BotCallsApi
