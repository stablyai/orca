// `orca bot post --to owner`: proactive post to a bot's paired owner DM on a desktop connector.
import { randomUUID } from 'node:crypto'
import { parseOwnerTarget } from '../../shared/automation-bot-target'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { callerChat } from '../automations/automation-caller-chat'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { readMessageText } from '../slack/slack-action-args'
import { findBot } from './bot'

export type BotPostResult = {
  status: 'queued'
  source: 'lark' | 'telegram' | 'imessage'
  place: string
}

export const BOT_POST_HANDLERS: Record<string, CommandHandler> = {
  'bot post': async ({ flags, client, json, cwd }) => {
    const rawTo = getRequiredStringFlag(flags, 'to')
    const target = parseOwnerTarget(rawTo)
    if (!target) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--to must be owner or owner:<feishu|lark|telegram|imessage>'
      )
    }
    const text = await readMessageText(flags, cwd, true)
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const result = await client.call<BotPostResult>('connector.postOwner', {
      ...callerChat(),
      ...(botId ? { botId } : {}),
      ...(target.connector ? { connector: target.connector } : {}),
      postId: randomUUID(),
      text
    })
    printResult(result, json, (value) => `Queued for ${value.place}.`)
  }
}
