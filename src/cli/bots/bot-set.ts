import { BOT_AGENTS, BOT_HELD_BACK_AGENTS, isBotAgent } from '../../shared/bot-types'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  BOT_CODE_WORK,
  BOT_QUESTIONS,
  BOT_WORK_CHOICE_DEFAULTS,
  botWorkChoices,
  type BotWorkChoiceDefaults,
  type BotWorkChoices
} from '../../shared/bots/settings/bot-work-choices'
import { BotSetupEditSchema, type BotSetupEdit } from '../../shared/rpc-contract/bots-params'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'
import { readCallerBot } from './bot-caller-choices'

type Flags = Map<string, string | boolean>

const defaultToNull = (value: string) => (value.toLowerCase() === 'default' ? null : value)
function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

function parseBotSetSetupEdit(flags: Flags): BotSetupEdit {
  const rawAgent = getPresentNonBlankStringFlag(flags, 'agent')
  const rawModel = getPresentNonBlankStringFlag(flags, 'model')
  const rawEffort = getPresentNonBlankStringFlag(flags, 'effort')
  if (rawAgent === undefined && rawModel === undefined && rawEffort === undefined) {
    invalid('Pass --agent, --model, --effort, or a combination; or --code-work, --questions.')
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

/** `--code-work` and `--questions`, `default` as null; null when neither was passed. */
function parseWorkChoices(flags: Flags) {
  const read = <T extends string>(flag: string, values: readonly T[]): T | null | undefined => {
    const raw = getPresentNonBlankStringFlag(flags, flag)?.toLowerCase()
    const value = values.find((entry) => entry === raw)
    if (raw !== undefined && raw !== 'default' && !value) {
      invalid(`--${flag} takes ${values.join(', ')} or default.`)
    }
    return raw === 'default' ? null : value
  }
  const codeWork = read('code-work', BOT_CODE_WORK)
  const questions = read('questions', BOT_QUESTIONS)
  return codeWork === undefined && questions === undefined
    ? null
    : {
        ...(codeWork !== undefined ? { codeWork } : {}),
        ...(questions !== undefined ? { questions } : {})
      }
}

const isUnknownKeyError = (error: unknown, key: RegExp): boolean =>
  error instanceof RuntimeClientError &&
  error.code === 'invalid_argument' &&
  /unrecognized key/i.test(error.message) &&
  key.test(error.message)

function savedChoices(who: string, { codeWork, questions }: BotWorkChoices): string {
  return [
    `Saved for ${who}: ${codeWork === 'self' ? 'the bot does code work itself' : 'worker agents do code work'}; questions go to ${questions === 'chat' ? 'the chat only' : 'the chat and Needs you'}.`,
    'Open chats follow from their next message; running workers finish and open items stay.',
    'If your owner asked for this in chat, tell them in one line what changed.'
  ].join(' ')
}

/** Saves how one bot works, or with `--all-bots` how every bot without its own answer does. */
async function setWorkChoices(
  { flags, client, json }: HandlerContext,
  choices: NonNullable<ReturnType<typeof parseWorkChoices>>
): Promise<void> {
  if (['agent', 'model', 'effort'].some((flag) => flags.has(flag))) {
    invalid('Set --code-work and --questions apart from --agent, --model and --effort.')
  }
  const name = getPresentNonBlankStringFlag(flags, 'bot')
  if (flags.has('all-bots')) {
    if (name) {
      invalid('Pass --bot or --all-bots, not both.')
    }
    const { codeWork, questions } = choices
    const result = await callBots<{ settings: BotWorkChoiceDefaults }>(client, 'settings.update', {
      ...(codeWork !== undefined
        ? { botCodeWork: codeWork ?? BOT_WORK_CHOICE_DEFAULTS.codeWork }
        : {}),
      ...(questions !== undefined
        ? { botQuestions: questions ?? BOT_WORK_CHOICE_DEFAULTS.questions }
        : {})
    })
    printResult(result, json, ({ settings }) =>
      savedChoices('every bot without its own answer', botWorkChoices(null, settings))
    )
    return
  }
  const bot = name ? await findBot(client, name) : await readCallerBot(client)
  if (!bot) {
    invalid('Pass --bot <name>, or --all-bots.')
  }
  const botToken = !client.isRemote ? readInjectedBotToken() : undefined
  const result = await callBots<{ bot: Bot }>(client, 'bots.update', {
    botId: bot.id,
    ...(botToken ? { botToken } : {}),
    updates: choices
  })
  const { settings } = (await callBots<{ settings: BotWorkChoiceDefaults }>(client, 'settings.get'))
    .result
  printResult(result, json, (value) =>
    savedChoices(value.bot.name, botWorkChoices(value.bot, settings))
  )
}

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async (ctx) => {
    const { flags, client, json } = ctx
    const choices = parseWorkChoices(flags)
    if (choices) {
      await setWorkChoices(ctx, choices).catch((error: unknown) => {
        if (isUnknownKeyError(error, /codeWork|questions/i)) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'The host running this bot is on an older Orca that has no such setting. Update Orca on that host and try again.'
          )
        }
        throw error
      })
      return
    }
    const setupEdit = parseBotSetSetupEdit(flags)
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const botToken = !client.isRemote ? readInjectedBotToken() : undefined
    let result: Awaited<ReturnType<typeof callBots<'bots.update'>>>
    try {
      result = await callBots(client, 'bots.update', {
        botId: bot.id,
        ...(botToken ? { botToken } : {}),
        updates: { setupEdit }
      })
    } catch (error) {
      if (isUnknownKeyError(error, /setupEdit/)) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'The host running this bot is on an older Orca build that does not support validated bot setup edits yet. Update Orca on that host and try again.'
        )
      }
      throw error
    }
    printResult(result, json, ({ bot: updated }) => {
      const model = updated.launch?.model ?? 'the default model'
      const effort = updated.launch?.options?.effort
      return `Updated ${updated.name}'s default for future chats and automations to ${updated.agent} with ${model}${effort ? ` (effort ${effort})` : ''}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
    })
  }
}
