// `orca telegram …`: status, allowlist inspection and proactive DMs.
import {
  botTelegramBots,
  telegramMembersOf,
  type Bot,
  type BotTelegramLink
} from '../../shared/bot-types'
import {
  BOT_TELEGRAM_OFF,
  TELEGRAM_NUMERIC_ID_PATTERN,
  type ConnectorTelegramSendResult,
  type ConnectorTelegramState
} from '../../shared/connector-bot-telegram-contract'
import {
  getOptionalStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { callBots, findBot, type BotsListResult } from '../bots/bot'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { readMessageText } from '../slack/slack-action-args'

type TelegramRpcResult<T> = { ok: true; value: T } | { ok: false; error: string }

function unwrapRpc<T>(res: TelegramRpcResult<T>): T {
  if (res.ok) {
    return res.value
  }
  if (res.error === BOT_TELEGRAM_OFF) {
    throw new RuntimeClientError(
      BOT_TELEGRAM_OFF,
      'Telegram connector is disabled on this host. Start Orca with ORCA_TELEGRAM_CONNECTOR=1.'
    )
  }
  throw new RuntimeClientError(res.error, res.error)
}

function assertNumericId(value: string, flag: string): string {
  const trimmed = value.trim()
  if (!TELEGRAM_NUMERIC_ID_PATTERN.test(trimmed)) {
    throw new RuntimeClientError('invalid_argument', `${flag} must be a numeric Telegram user ID.`)
  }
  return trimmed
}

function pickTelegramLink(bot: Bot, explicitId: string | undefined): BotTelegramLink {
  const links = botTelegramBots(bot)
  if (explicitId) {
    const found = links.find((l) => l.telegramBotId === explicitId)
    if (!found) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Bot ${bot.name} has no Telegram bot ${explicitId}.`
      )
    }
    return found
  }
  if (links.length === 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Bot ${bot.name} is not connected to Telegram.`
    )
  }
  if (links.length > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Bot ${bot.name} has multiple Telegram bots; pass --telegram-bot <id>.`
    )
  }
  return links[0]!
}

function telegramMembersFor(bot: Bot, telegramBotId: string) {
  return telegramMembersOf(bot.members, telegramBotId)
}

export const TELEGRAM_HANDLERS: Record<string, CommandHandler> = {
  'telegram status': async ({ flags, client, json }) => {
    const selector = getPresentStringFlag(flags, 'bot')
    const filterBot = selector ? await findBot(client, selector) : null
    const [stateEnvelope, { result: listRes }] = await Promise.all([
      callBots<TelegramRpcResult<ConnectorTelegramState>>(client, 'bots.telegram.state'),
      callBots<BotsListResult>(client, 'bots.list')
    ])
    const state = unwrapRpc(stateEnvelope.result)
    const botById = new Map(listRes.bots.map((b) => [b.id, b]))
    const bots = state.bots.filter((entry) => !filterBot || entry.botId === filterBot.id)
    printResult({ ...stateEnvelope, result: { bots } }, json, ({ bots: rows }) =>
      rows.length === 0
        ? 'No Telegram bots connected.'
        : rows
            .map((r) => {
              const bot = botById.get(r.botId)
              const members = bot ? telegramMembersFor(bot, r.telegramBotId).length : 0
              const owner = r.ownerTelegramUserId ? `owner:${r.ownerTelegramUserId}` : 'no owner'
              return `@${r.botUsername} (${r.telegramBotId}) -> ${bot?.name ?? r.botId}  [${r.pollState}]  ${owner}  +${members} allowed`
            })
            .join('\n')
    )
  },

  'telegram allowlist list': async ({ flags, client, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot')
    const listEnvelope = await callBots<BotsListResult>(client, 'bots.list')
    const key = selector.toLowerCase()
    const bot =
      listEnvelope.result.bots.find((entry) => entry.id === selector) ??
      listEnvelope.result.bots.find((entry) => entry.name.toLowerCase() === key)
    if (!bot) {
      throw new RuntimeClientError('invalid_argument', `No bot named ${selector}`)
    }
    const link = pickTelegramLink(bot, getOptionalStringFlag(flags, 'telegram-bot'))
    const members = telegramMembersFor(bot, link.telegramBotId)
    printResult(
      {
        ...listEnvelope,
        result: {
          botId: bot.id,
          telegramBotId: link.telegramBotId,
          ownerTelegramUserId: link.ownerTelegramUserId ?? null,
          members: members.map((m) => ({ userId: m.id, name: m.name }))
        }
      },
      json,
      (val) => {
        const lines = [
          `Telegram allowlist for ${bot.name} (@${link.botUsername}):`,
          `  owner: ${val.ownerTelegramUserId ?? '(unset)'}`,
          ...(val.members.length > 0
            ? val.members.map((m) => `  member: ${m.userId} (${m.name})`)
            : ['  members: (none)'])
        ]
        return lines.join('\n')
      }
    )
  },

  'telegram send': async ({ flags, client, json, cwd }) => {
    const userId = assertNumericId(getRequiredStringFlag(flags, 'to'), '--to')
    const text = await readMessageText(flags, cwd, true)
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const telegramBotId = getOptionalStringFlag(flags, 'telegram-bot')
    const res = await callBots<TelegramRpcResult<ConnectorTelegramSendResult>>(
      client,
      'bots.telegram.send',
      {
        ...(botId ? { botId } : {}),
        ...(telegramBotId ? { telegramBotId } : {}),
        userId,
        text
      }
    )
    const sent = unwrapRpc(res.result)
    printResult(
      { ...res, result: sent },
      json,
      (v) => `Sent Telegram DM to ${v.chatId} (message ${v.messageId}).`
    )
  }
}
