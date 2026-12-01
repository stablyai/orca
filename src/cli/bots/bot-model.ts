import { randomUUID } from 'node:crypto'
import type { BotLaunch } from '../../shared/bots/bot-launch'
import { BOT_CHAT_ID_PREFIX } from '../../shared/bots/bot-chat-row'
import type {
  BotModelChat,
  BotModelChatResult,
  BotModelValues
} from '../../shared/bots/bot-model-change'
import {
  readInjectedAgentSessionId,
  readInjectedBotToken
} from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { oneLine } from '../workspaces/worktree-ps-format'
import { findBot } from './bot'

type BotModelBot = { id: string; name: string; agent: string; launch: BotLaunch | null }
type BotModelReadResult = { bot: BotModelBot; chats: BotModelChat[] }
type BotModelWriteResult = {
  bot: BotModelBot
  dryRun: boolean
  launch: { previous: BotLaunch | null; current: BotLaunch | null; outcome?: string }
  chats: BotModelChatResult[]
  receiptId?: string | null
}

/** The bot run and chat this runs from, so a bot's own run changes only its own bot. */
function caller(): { botToken?: string; callerSessionId?: string } {
  const botToken = readInjectedBotToken()
  const callerSessionId = readInjectedAgentSessionId()
  return { ...(botToken ? { botToken } : {}), ...(callerSessionId ? { callerSessionId } : {}) }
}

const SCOPES = ['defaults', 'home', 'all-chats'] as const

function formatValues(values: BotModelValues): string {
  return `${values.model ?? '(no model picked)'}${values.effort ? `, effort ${values.effort}` : ''}`
}

function formatLaunch(launch: BotLaunch | null): string {
  return launch?.model
    ? formatValues({ model: launch.model, effort: launch.options?.effort ?? null })
    : 'the native chat defaults'
}

function chatName(chat: { id: string; home: boolean; title: string | null }): string {
  const title = oneLine(chat.title)
  return `${BOT_CHAT_ID_PREFIX}${chat.id}  ${chat.home ? 'Home Chat' : title ? JSON.stringify(title) : '(untitled)'}`
}

function formatRead(result: BotModelReadResult): string {
  const { bot } = result
  return [
    `${bot.name} (${bot.agent}): new chats and background runs start on ${formatLaunch(bot.launch)}`,
    ...result.chats.map((chat) =>
      [
        chatName(chat),
        chat.skip ? `left alone: ${chat.skip}` : formatValues(chat.current),
        ...(chat.skip === 'provider-mismatch' ? [`(${chat.provider})`] : [])
      ].join('  ')
    )
  ].join('\n')
}

function formatWrite(result: BotModelWriteResult): string {
  const { bot, launch } = result
  const verb = result.dryRun ? 'would start' : 'start'
  // Every chat a write touched or could not; the rest were already there or are not the bot's to move.
  const shown = result.chats.filter(
    (chat) =>
      chat.outcome === 'skipped-changed' ||
      (chat.outcome !== 'unchanged' && !chat.outcome.startsWith('skipped-'))
  )
  const skipped = result.chats.length - shown.length
  return [
    launch.outcome === 'skipped-changed'
      ? `${bot.name}: new chats and background runs stay on ${formatLaunch(launch.current)}, changed since that set`
      : `${bot.name}: new chats and background runs ${verb} on ${formatLaunch(launch.current)} (was ${formatLaunch(launch.previous)})`,
    ...shown.map(
      (chat) =>
        `${chatName(chat)}  ${chat.outcome}: ${formatValues(chat.current)} (was ${formatValues(chat.previous)})${chat.reason ? `  ${chat.reason}` : ''}`
    ),
    ...(skipped
      ? [`${skipped} other chat(s) already on it or left alone; --json lists each and why.`]
      : []),
    ...(result.receiptId
      ? [`To undo it: orca bot model restore --receipt ${result.receiptId}`]
      : [])
  ].join('\n')
}

function readScope(value: string | undefined): (typeof SCOPES)[number] {
  const scope = value ?? 'defaults'
  const known = SCOPES.find((entry) => entry === scope)
  if (!known) {
    throw new RuntimeClientError('invalid_argument', `--scope takes one of: ${SCOPES.join(', ')}`)
  }
  return known
}

export const BOT_MODEL_HANDLERS: Record<string, CommandHandler> = {
  'bot model get': async ({ flags, client, json }) => {
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const result = await client.call<BotModelReadResult>('bots.model.read', { botId: bot.id })
    printResult(result, json, formatRead)
  },
  'bot model set': async ({ flags, client, json }) => {
    const model = getRequiredStringFlag(flags, 'model')
    const effort = getOptionalStringFlag(flags, 'effort')
    const scope = readScope(getOptionalStringFlag(flags, 'scope'))
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const dryRun = flags.has('dry-run')
    // Chosen here and shown first, so a call cut off midway can still be undone.
    const receiptId = dryRun ? undefined : randomUUID()
    if (receiptId) {
      process.stderr.write(`Receipt ${receiptId}: orca bot model restore --receipt ${receiptId}\n`)
    }
    const result = await client.call<BotModelWriteResult>('bots.model.set', {
      ...caller(),
      ...(receiptId ? { receiptId } : {}),
      botId: bot.id,
      model,
      ...(effort ? { effort } : {}),
      scope,
      ...(dryRun ? { dryRun: true } : {})
    })
    printResult(result, json, formatWrite)
  },
  'bot model restore': async ({ flags, client, json }) => {
    const result = await client.call<BotModelWriteResult>('bots.model.restore', {
      ...caller(),
      receiptId: getRequiredStringFlag(flags, 'receipt'),
      ...(flags.has('dry-run') ? { dryRun: true } : {})
    })
    printResult(result, json, formatWrite)
  }
}
