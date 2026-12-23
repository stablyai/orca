import { BOT_AGENTS, BOT_HELD_BACK_AGENTS, isBotAgent, type Bot } from '../../shared/bot-types'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BotSetupEditSchema, type BotSetupEdit } from '../../shared/rpc-contract/bots-params'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveClaudeAccountId } from '../accounts/account-selection'
import { callBots, findBot } from './bot'

const SETUP_FLAGS = ['agent', 'model', 'effort'] as const
const defaultToNull = (value: string) => (value.toLowerCase() === 'default' ? null : value)
function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

function parseBotSetSetupEdit(flags: Map<string, string | boolean>): BotSetupEdit {
  const rawAgent = getPresentNonBlankStringFlag(flags, 'agent')
  const rawModel = getPresentNonBlankStringFlag(flags, 'model')
  const rawEffort = getPresentNonBlankStringFlag(flags, 'effort')
  if (rawAgent === undefined && rawModel === undefined && rawEffort === undefined) {
    invalid('Pass --agent, --model, --effort, --claude-account, or a combination.')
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

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async ({ flags, client, json }) => {
    const accountQuery = getPresentNonBlankStringFlag(flags, 'claude-account')
    const setupEdit =
      accountQuery !== undefined && !SETUP_FLAGS.some((flag) => flags.has(flag))
        ? undefined
        : parseBotSetSetupEdit(flags)
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const claudeAccountId =
      accountQuery === undefined
        ? undefined
        : accountQuery.toLowerCase() === 'none'
          ? null
          : await resolveClaudeAccountId(client, accountQuery)
    const botToken = !client.isRemote ? readInjectedBotToken() : undefined
    let result: Awaited<ReturnType<typeof callBots<{ bot: Bot }>>>
    try {
      result = await callBots<{ bot: Bot }>(client, 'bots.update', {
        botId: bot.id,
        ...(botToken ? { botToken } : {}),
        updates: {
          ...(setupEdit ? { setupEdit } : {}),
          ...(claudeAccountId !== undefined ? { claudeAccountId } : {})
        }
      })
    } catch (error) {
      if (isUnsupportedSetupEditError(error)) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'The host running this bot is on an older Orca build that does not support validated bot setup edits yet. Update Orca on that host and try again.'
        )
      }
      throw error
    }
    printResult(result, json, ({ bot: updated }) =>
      [
        setupEdit ? setupLine(updated) : null,
        claudeAccountId === undefined ? null : accountLine(bot, claudeAccountId, accountQuery)
      ]
        .filter((line) => line !== null)
        .join(' ')
    )
  }
}

function setupLine(updated: Bot): string {
  const model = updated.launch?.model ?? 'the default model'
  const effort = updated.launch?.options?.effort
  return `Updated ${updated.name}'s default for future chats and automations to ${updated.agent} with ${model}${effort ? ` (effort ${effort})` : ''}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
}

function accountLine(updated: Bot, claudeAccountId: string | null, query?: string): string {
  return claudeAccountId
    ? `${updated.name}'s chats now run on Claude account ${query}, whatever this computer selects, except a WSL chat; a chat started with --account keeps that account. Its other running chats move to it on their next message once any work in progress has finished; a chat whose history that account cannot read refuses to continue, so start a new chat there. Claude workers it starts as chats from now on run on it too; workers already started keep their account.`
    : `${updated.name}'s chats follow this computer's Claude account selection again; a chat started with --account, or a worker the bot already started, keeps its account.`
}
