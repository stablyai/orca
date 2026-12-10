// `orca telegram …`: direct BotFather setup, status, allowlist management & allowlisted DM send.
import { readFileSync } from 'node:fs'
import {
  botMemberSource,
  botTelegramBots,
  type Bot,
  type BotTelegramLink
} from '../../shared/bot-types'
import {
  BOT_TELEGRAM_OFF,
  isValidTelegramBotToken,
  TELEGRAM_NUMERIC_ID_PATTERN,
  type ConnectorTelegramFinishConnectResult,
  type ConnectorTelegramSendResult,
  type ConnectorTelegramState
} from '../../shared/connector-bot-telegram-contract'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import { decodeInputText, readStdin } from '../arguments/flag-or-stdin-payload'
import {
  getOptionalStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { callBots, findBot, type BotsListResult } from '../bots/bot'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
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

function parseAllowList(raw: string | undefined): { userId: string }[] {
  if (!raw) {
    return []
  }
  const seen = new Set<string>()
  const out: { userId: string }[] = []
  for (const part of raw.split(',')) {
    const id = part.trim()
    if (!id) {
      continue
    }
    assertNumericId(id, '--allow')
    if (!seen.has(id)) {
      seen.add(id)
      out.push({ userId: id })
    }
  }
  return out
}

async function readBotToken(flags: HandlerContext['flags'], cwd: string): Promise<string> {
  const fromStdin = flags.has('token-stdin')
  const fromFile = getOptionalStringFlag(flags, 'token-file')
  if (fromStdin === Boolean(fromFile)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass either --token-stdin or --token-file <path>.'
    )
  }
  const raw = fromStdin
    ? await readStdin('Telegram bot token')
    : decodeInputText(readFileSync(resolveCallerFilePath(cwd, fromFile!)), '--token-file')
  const token = raw.trim()
  if (!isValidTelegramBotToken(token)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Invalid Telegram bot token format (expected <numeric_id>:<secret> from @BotFather).'
    )
  }
  return token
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
  return bot.members.filter(
    (m) => botMemberSource(m) === 'telegram' && (!m.workspaceId || m.workspaceId === telegramBotId)
  )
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

  'telegram connect': async ({ flags, client, json, cwd }) => {
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const ownerUserId = assertNumericId(getRequiredStringFlag(flags, 'owner'), '--owner')
    const ownerName = getOptionalStringFlag(flags, 'owner-name')
    const allowedUsers = parseAllowList(getOptionalStringFlag(flags, 'allow'))
    const clearExistingWebhook = flags.has('clear-webhook')
    const token = await readBotToken(flags, cwd)
    const res = await callBots<TelegramRpcResult<ConnectorTelegramFinishConnectResult>>(
      client,
      'bots.telegram.connect',
      {
        botId: bot.id,
        token,
        ownerUserId,
        ...(ownerName ? { ownerName } : {}),
        ...(allowedUsers.length > 0 ? { allowedUsers } : {}),
        ...(clearExistingWebhook ? { clearExistingWebhook: true } : {})
      }
    )
    const outcome = unwrapRpc(res.result)
    if (outcome.status === 'webhook_conflict') {
      throw new RuntimeClientError(
        'webhook_conflict',
        `Telegram bot already has a webhook (${outcome.webhookUrl}). Re-run with --clear-webhook to replace it.`
      )
    }
    if (outcome.status === 'auth_error') {
      throw new RuntimeClientError(
        'auth_error',
        `Telegram rejected the bot token (${outcome.error}).`
      )
    }
    printResult(
      { ...res, result: outcome.bot },
      json,
      (connected) =>
        `Connected @${connected.botUsername} (${connected.telegramBotId}) to ${bot.name} [owner: ${connected.ownerTelegramUserId ?? ownerUserId}].`
    )
  },

  'telegram disconnect': async ({ flags, client, json }) => {
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const link = pickTelegramLink(bot, getOptionalStringFlag(flags, 'telegram-bot'))
    const res = await callBots<TelegramRpcResult<undefined>>(client, 'bots.telegram.disconnect', {
      botId: bot.id,
      telegramBotId: link.telegramBotId
    })
    unwrapRpc(res.result)
    printResult(
      { ...res, result: { botId: bot.id, telegramBotId: link.telegramBotId } },
      json,
      () => `Disconnected @${link.botUsername} (${link.telegramBotId}) from ${bot.name}.`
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

  'telegram allowlist add': async ({ flags, client, json }) => {
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const link = pickTelegramLink(bot, getOptionalStringFlag(flags, 'telegram-bot'))
    const userId = assertNumericId(getRequiredStringFlag(flags, 'user'), '--user')
    const name = getOptionalStringFlag(flags, 'name') ?? userId
    const res = await callBots<{ bot: Bot }>(client, 'bots.update', {
      botId: bot.id,
      updates: {
        addMembers: [{ id: userId, name, source: 'telegram', workspaceId: link.telegramBotId }]
      }
    })
    printResult(
      { ...res, result: { botId: bot.id, telegramBotId: link.telegramBotId, userId, name } },
      json,
      () => `Added Telegram user ${userId} (${name}) to ${bot.name}'s allowlist.`
    )
  },

  'telegram allowlist remove': async ({ flags, client, json }) => {
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const link = pickTelegramLink(bot, getOptionalStringFlag(flags, 'telegram-bot'))
    const userId = assertNumericId(getRequiredStringFlag(flags, 'user'), '--user')
    const res = await callBots<{ bot: Bot }>(client, 'bots.update', {
      botId: bot.id,
      updates: {
        removeMember: { id: userId, source: 'telegram', workspaceId: link.telegramBotId }
      }
    })
    printResult(
      { ...res, result: { botId: bot.id, telegramBotId: link.telegramBotId, userId } },
      json,
      () => `Removed Telegram user ${userId} from ${bot.name}'s allowlist.`
    )
  },

  'telegram send': async ({ flags, client, json, cwd }) => {
    const userId = assertNumericId(getRequiredStringFlag(flags, 'to'), '--to')
    const text = await readMessageText(flags, cwd, true)
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const callerSessionId = readInjectedAgentSessionId()
    const telegramBotId = getOptionalStringFlag(flags, 'telegram-bot')
    const res = await callBots<TelegramRpcResult<ConnectorTelegramSendResult>>(
      client,
      'bots.telegram.send',
      {
        ...(botId ? { botId } : {}),
        ...(callerSessionId ? { callerSessionId } : {}),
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
