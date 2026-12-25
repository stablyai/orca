// `orca bot ask`: synchronous one-shot CLI query against an existing Orca bot.
import {
  BOT_ASK_CLIENT_GRACE_MS,
  BOT_ASK_DEFAULT_TIMEOUT_MS,
  BOT_ASK_MAX_TIMEOUT_MS,
  type BotAskResult
} from '../../shared/bots/bot-ask-result'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalPromptFlag,
  getPresentStringFlag
} from '../arguments/flags'
import { callerChat } from '../automations/automation-caller-chat'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'

export function parseBotAskTimeoutMs(flags: Map<string, string | boolean>): number {
  const seconds = getOptionalPositiveIntegerFlag(flags, 'timeout')
  if (seconds === undefined) {
    return BOT_ASK_DEFAULT_TIMEOUT_MS
  }
  const timeoutMs = seconds * 1000
  if (timeoutMs > BOT_ASK_MAX_TIMEOUT_MS) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--timeout can be at most ${BOT_ASK_MAX_TIMEOUT_MS / 1000} seconds.`
    )
  }
  return timeoutMs
}

export function botAskExitCode(result: Pick<BotAskResult, 'status' | 'outcome'>): number {
  if (result.status === 'done' && result.outcome === 'success') {
    return 0
  }
  if (result.status === 'timed_out') {
    return 2
  }
  return 1
}

export function formatBotAskResult(result: BotAskResult): string {
  if (result.status === 'done' && result.outcome === 'success') {
    return result.reply ?? ''
  }
  return result.error ?? `${result.status}${result.outcome ? ` (${result.outcome})` : ''}`
}

async function callBotAsk(
  client: RuntimeClient,
  params: {
    bot?: string
    callerSessionId?: string
    prompt: string
    ephemeral?: boolean
    timeoutMs: number
  }
) {
  try {
    return await client.call<BotAskResult>('bots.ask', params, {
      timeoutMs: params.timeoutMs + BOT_ASK_CLIENT_GRACE_MS
    })
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      const target = client.isRemote
        ? 'That Orca server does not support `orca bot ask` yet.'
        : 'This running Orca is older and does not support `orca bot ask`.'
      throw new RuntimeClientError('incompatible_runtime', `${target} Update Orca and try again.`)
    }
    throw error
  }
}

export const BOT_ASK_HANDLERS: Record<string, CommandHandler> = {
  'bot ask': async ({ flags, client, json }) => {
    const prompt = getOptionalPromptFlag(flags)
    if (prompt === undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Missing prompt. Pass `<prompt>` or `--prompt <text>`.'
      )
    }
    const bot = getPresentStringFlag(flags, 'bot')
    const ephemeral = flags.has('ephemeral')
    const timeoutMs = parseBotAskTimeoutMs(flags)
    const response = await callBotAsk(client, {
      ...(bot !== undefined ? { bot } : {}),
      ...callerChat(),
      prompt,
      ...(ephemeral ? { ephemeral: true } : {}),
      timeoutMs
    })
    printResult(response, json, formatBotAskResult)
    const exitCode = botAskExitCode(response.result)
    if (exitCode !== 0) {
      process.exitCode = exitCode
    }
  }
}
