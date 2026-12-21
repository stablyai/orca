import { BOT_AGENTS, BOT_HELD_BACK_AGENTS, isBotAgent, type Bot } from '../../shared/bot-types'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BotSetupEditSchema, type BotSetupEdit } from '../../shared/rpc-contract/bots-params'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'
import { formatBotFallbackLine, formatBotShow } from './bot-fallback-format'
import {
  BOT_FALLBACK_AGENTS_MAX,
  normalizeBotFallbackAgents,
  parseBotFallbackAgents
} from '../../shared/bots/bot-fallback-agents'

const defaultToNull = (value: string) => (value.toLowerCase() === 'default' ? null : value)
function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

function parseBotSetFallback(flags: Map<string, string | boolean>): Bot['agent'][] | undefined {
  const raw = flags.get('fallback')
  if (raw === undefined) {
    return undefined
  }
  if (typeof raw !== 'string') {
    invalid('--fallback takes an ordered, comma-separated agent list, or none to clear it.')
  }
  const parsed = parseBotFallbackAgents(raw)
  if ('unknown' in parsed) {
    invalid(
      `Bots can't run on ${parsed.unknown}; use --fallback with agents from: ${BOT_AGENTS.join(', ')}, or none.`
    )
  }
  if (parsed.agents.length > BOT_FALLBACK_AGENTS_MAX) {
    invalid(`--fallback lists at most ${BOT_FALLBACK_AGENTS_MAX} agents.`)
  }
  return parsed.agents
}

function parseBotSetSetupEdit(flags: Map<string, string | boolean>): BotSetupEdit | undefined {
  const rawAgent = getPresentNonBlankStringFlag(flags, 'agent')
  const rawModel = getPresentNonBlankStringFlag(flags, 'model')
  const rawEffort = getPresentNonBlankStringFlag(flags, 'effort')
  if (rawAgent === undefined && rawModel === undefined && rawEffort === undefined) {
    if (flags.has('fallback')) {
      return undefined
    }
    invalid('Pass --agent, --model, --effort, --fallback, or a combination.')
  }
  if (rawAgent === 'bot') {
    invalid(`--agent bot is only for bot automations; pass one of: ${BOT_AGENTS.join(', ')}.`)
  }
  if (rawAgent !== undefined && !isBotAgent(rawAgent)) {
    const heldBack = BOT_HELD_BACK_AGENTS.some((entry) => entry === rawAgent)
    invalid(
      `Bots can't run on ${rawAgent}${heldBack ? ' yet' : ''}; use one of: ${BOT_AGENTS.join(', ')}.`
    )
  }
  const parsed = BotSetupEditSchema.safeParse({
    ...(rawAgent !== undefined ? { agent: rawAgent } : {}),
    ...(rawModel !== undefined ? { model: defaultToNull(rawModel) } : {}),
    ...(rawEffort !== undefined ? { effort: defaultToNull(rawEffort) } : {})
  })
  if (!parsed.success) {
    invalid(parsed.error.issues[0]?.message ?? 'Invalid launch choice')
  }
  return parsed.data
}

const isUnsupportedSetupEditError = (error: unknown) =>
  error instanceof RuntimeClientError &&
  error.code === 'invalid_argument' &&
  /unrecognized key.*setupEdit/i.test(error.message)

const isUnsupportedFallbackError = (error: unknown) =>
  error instanceof RuntimeClientError &&
  error.code === 'invalid_argument' &&
  /unrecognized key.*fallbackAgents/i.test(error.message)

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot show': async ({ flags, client, json }) => {
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    console.log(
      json
        ? JSON.stringify(
            {
              ok: true,
              result: {
                id: bot.id,
                name: bot.name,
                agent: bot.agent,
                fallbackAgents: bot.fallbackAgents ?? [],
                lastFallback: bot.lastFallback ?? null
              }
            },
            null,
            2
          )
        : formatBotShow(bot)
    )
  },
  'bot set': async ({ flags, client, json }) => {
    const fallbackAgents = parseBotSetFallback(flags)
    const setupEdit = parseBotSetSetupEdit(flags)
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const primary = setupEdit?.agent ?? bot.agent
    if (
      fallbackAgents &&
      normalizeBotFallbackAgents(primary, fallbackAgents).length !== fallbackAgents.length
    ) {
      invalid(
        `--fallback lists each agent once and not the primary agent (${primary}); it is already the first one the bot runs on.`
      )
    }
    const botToken = !client.isRemote ? readInjectedBotToken() : undefined
    let result: Awaited<ReturnType<typeof callBots<{ bot: Bot }>>>
    try {
      result = await callBots<{ bot: Bot }>(client, 'bots.update', {
        botId: bot.id,
        ...(botToken ? { botToken } : {}),
        updates: {
          ...(setupEdit ? { setupEdit } : {}),
          ...(fallbackAgents ? { fallbackAgents } : {})
        }
      })
    } catch (error) {
      if (isUnsupportedFallbackError(error)) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'The host running this bot is on an older Orca build that does not support fallback agents yet. Update Orca on that host and try again.'
        )
      }
      if (isUnsupportedSetupEditError(error)) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'The host running this bot is on an older Orca build that does not support validated bot setup edits yet. Update Orca on that host and try again.'
        )
      }
      throw error
    }
    printResult(result, json, ({ bot: updated }) => {
      if (!setupEdit) {
        return `Updated ${updated.name}'s ${formatBotFallbackLine(updated)}`
      }
      const model = updated.launch?.model ?? 'the default model'
      const effort = updated.launch?.options?.effort
      const fallback = fallbackAgents ? ` ${formatBotFallbackLine(updated)}` : ''
      return `Updated ${updated.name}'s default for future chats and automations to ${updated.agent} with ${model}${effort ? ` (effort ${effort})` : ''}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.${fallback}`
    })
  }
}
