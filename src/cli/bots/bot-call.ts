// `orca bot call`: ring the bot's owner in Orca for a voice call in the calling chat.
import { getPresentNonBlankStringFlag } from '../arguments/flags'
import { callerChat } from '../automations/automation-caller-chat'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { BOT_CALL_RING_MS, type BotCallOutcome } from '../../shared/bots/bot-voice-call'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

export type BotCallResult = { outcome: BotCallOutcome | 'ringing' | 'muted' }

// The host answers once the ring ends; leave room past it for the round trip.
const CALL_TIMEOUT_MS = BOT_CALL_RING_MS + 30_000

const OUTCOME_LINES: Record<BotCallResult['outcome'], string> = {
  accepted: 'Accepted: the owner picked up, and the call opens in this chat.',
  declined: 'Declined.',
  missed: 'Missed: no answer.',
  ringing: 'Ringing.',
  muted: 'Not rung: notifications are muted for this bot.'
}

export function botCallParams(flags: Map<string, string | boolean>): {
  message?: string
  wait: boolean
} {
  const message = getPresentNonBlankStringFlag(flags, 'message')
  return { ...(message ? { message } : {}), wait: flags.get('no-wait') !== true }
}

export const BOT_CALL_HANDLERS: Record<string, CommandHandler> = {
  'bot call': async ({ flags, client, json }) => {
    const caller = callerChat()
    if (!caller.callerSessionId) {
      throw new RuntimeClientError('invalid_argument', "Run orca bot call from the bot's chat.")
    }
    const params = botCallParams(flags)
    const botToken = readInjectedBotToken()
    const result = await client.call<BotCallResult>(
      'bots.call',
      { ...caller, ...(botToken ? { botToken } : {}), ...params },
      params.wait ? { timeoutMs: CALL_TIMEOUT_MS } : undefined
    )
    printResult(result, json, (value) => OUTCOME_LINES[value.outcome])
  }
}
