import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import {
  BOT_CHAT_AUTO_CLOSE_CHOICES,
  parseChatIdleShutdown,
  type BotChatAutoClose
} from '../../shared/bots/bot-chat-lifecycle'
import { callBots, findBot } from './bot'

function autoCloseFlag(flags: Map<string, string | boolean>): BotChatAutoClose | undefined {
  const value = getOptionalStringFlag(flags, 'auto-close')
  if (value === undefined) {
    return undefined
  }
  const choice = BOT_CHAT_AUTO_CLOSE_CHOICES.find((entry) => entry === value.trim())
  if (!choice) {
    throw new RuntimeClientError('invalid_argument', '--auto-close takes on-item-done or off.')
  }
  return choice
}

function idleShutdownFlag(flags: Map<string, string | boolean>): number | null | undefined {
  const value = getOptionalStringFlag(flags, 'idle-shutdown')
  if (value === undefined) {
    return undefined
  }
  try {
    return parseChatIdleShutdown(value)
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      error instanceof Error ? error.message : String(error)
    )
  }
}

export const BOT_CHAT_POLICY_HANDLERS: Record<string, CommandHandler> = {
  'bot chat-policy set': async ({ flags, client, json }) => {
    const selector = getOptionalStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const autoClose = autoCloseFlag(flags)
    const idleStopMinutes = idleShutdownFlag(flags)
    if (autoClose === undefined && idleStopMinutes === undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --auto-close on-item-done|off, --idle-shutdown <minutes|off|default>, or both.'
      )
    }
    const result = await callBots<{ change: string }>(client, 'bots.chatPolicy.set', {
      ...callerChat(),
      ...(botId ? { botId } : {}),
      ...(autoClose !== undefined ? { autoClose } : {}),
      ...(idleStopMinutes !== undefined ? { idleStopMinutes } : {})
    })
    printResult(result, json, (value) => value.change)
  }
}
