import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import { BOT_AGENTS, BOT_HELD_BACK_AGENTS, isBotAgent } from '../../shared/bot-types'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  BOT_WORK_CHOICE_NAMES,
  type BotWorkChoicesEdit,
  BotWorkChoicesEditSchema
} from '#shared/bots/settings/bot-work-choices'
import { BotSetupEditSchema, type BotSetupEdit } from '../../shared/rpc-contract/bots-params'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot-client'
import { readCallerBot } from './caller-bot'

const defaultToNull = (value: string) => (value.toLowerCase() === 'default' ? null : value)
function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

function parseBotSetSetupEdit(flags: Map<string, string | boolean>): BotSetupEdit {
  const rawAgent = getPresentNonBlankStringFlag(flags, 'agent')
  const rawModel = getPresentNonBlankStringFlag(flags, 'model')
  const rawEffort = getPresentNonBlankStringFlag(flags, 'effort')
  if (rawAgent === undefined && rawModel === undefined && rawEffort === undefined) {
    invalid(
      'Pass --agent, --model, --effort, --code-work, --questions or --wake-home-on-side-chat-failure.'
    )
  }
  if (rawAgent === 'bot') {
    invalid(`--agent bot is only for bot automations; pass one of: ${BOT_AGENTS.join(', ')}.`)
  }
  if (rawAgent !== undefined) {
    const agentLabel: string = rawAgent
    if (!isBotAgent(rawAgent)) {
      const heldBack = BOT_HELD_BACK_AGENTS.some((entry) => entry === agentLabel)
      invalid(
        `Bots can't run on ${agentLabel}${heldBack ? ' yet' : ''}; use one of: ${BOT_AGENTS.join(', ')}.`
      )
    }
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
function parseWorkChoices(flags: HandlerContext['flags']): BotWorkChoicesEdit | null {
  const read = (flag: string) => {
    const raw = getPresentNonBlankStringFlag(flags, flag)
    return raw === undefined ? undefined : defaultToNull(raw.toLowerCase())
  }
  const raw = { codeWork: read('code-work'), questions: read('questions') }
  if (raw.codeWork === undefined && raw.questions === undefined) {
    return null
  }
  const parsed = BotWorkChoicesEditSchema.safeParse(raw)
  if (!parsed.success) {
    invalid('Pass --code-work self, workers or default; --questions chat, needs-you or default.')
  }
  return parsed.data
}

function unsupportedSetting(): never {
  throw new RuntimeClientError(
    'incompatible_runtime',
    'The host running this bot is on an older Orca build that does not support this setting yet. Update Orca on that host and try again.'
  )
}

/** An older host refuses a key it does not know; the rest of the command never reached it. */
async function onNewEnoughHost<T>(write: Promise<T>): Promise<T> {
  try {
    return await write
  } catch (error) {
    if (
      error instanceof RuntimeClientError &&
      error.code === 'invalid_argument' &&
      /unrecognized key.*(setupEdit|codeWork|questions|wakeHomeOnSideChatFailure)/i.test(
        error.message
      )
    ) {
      unsupportedSetting()
    }
    throw error
  }
}

function savedChoices(who: string, { codeWork, questions }: BotWorkChoicesEdit): string {
  const state = (value: string | null, on: string) =>
    value === null ? 'as the default' : value === on ? 'on' : 'off'
  const saved = [
    codeWork !== undefined &&
      `"${BOT_WORK_CHOICE_NAMES.codeWork}" is ${state(codeWork, 'workers')}`,
    questions !== undefined &&
      `"${BOT_WORK_CHOICE_NAMES.questions}" is ${state(questions, 'needs-you')}`
  ].filter(Boolean)
  return `Saved for ${who}: ${saved.join(', ')}. Open chats follow from their next message; running workers finish and open items stay. If someone asked you for this in chat, tell them in one line what changed.`
}

/** Saves how one bot works, or with `--all-bots` how every bot without its own answer does. */
async function setWorkChoices(
  { flags, client, json }: HandlerContext,
  choices: BotWorkChoicesEdit
): Promise<void> {
  if (['agent', 'model', 'effort'].some((flag) => flags.has(flag))) {
    invalid('Set --code-work and --questions apart from --agent, --model and --effort.')
  }
  const name = getPresentNonBlankStringFlag(flags, 'bot')
  if (flags.has('all-bots')) {
    if (name || Object.values(choices).includes(null)) {
      invalid('--all-bots takes no --bot, and self|workers or chat|needs-you, not default.')
    }
    const result = await client.call<RpcResultByMethod['settings.update']>('settings.update', {
      botCodeWork: choices.codeWork,
      botQuestions: choices.questions
    } satisfies RpcSendParamsExcept<'settings.update', 'botCodeWork' | 'botQuestions'>)
    printResult(result, json, () => savedChoices('every bot without its own answer', choices))
    return
  }
  const bot = name ? await findBot(client, name) : await readCallerBot(client)
  if (!bot) {
    invalid('Pass --bot <name>, or --all-bots.')
  }
  const botToken = !client.isRemote ? readInjectedBotToken() : undefined
  const result = await callBots(client, 'bots.update', {
    botId: bot.id,
    ...(botToken ? { botToken } : {}),
    updates: choices
  })
  printResult(result, json, (value) => savedChoices(value.bot.name, choices))
}

function parseSideChatFailureWake(flags: HandlerContext['flags']): boolean | undefined {
  const value = getPresentNonBlankStringFlag(flags, 'wake-home-on-side-chat-failure')?.toLowerCase()
  if (value === undefined) {
    return undefined
  }
  if (value !== 'on' && value !== 'off') {
    invalid('Pass --wake-home-on-side-chat-failure on or off.')
  }
  if (
    ['agent', 'model', 'effort', 'all-bots', 'code-work', 'questions'].some((flag) =>
      flags.has(flag)
    )
  ) {
    invalid('Set --wake-home-on-side-chat-failure separately for one bot with --bot <name>.')
  }
  return value === 'on'
}

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async (ctx) => {
    const { flags, client, json } = ctx
    const wakeHomeOnSideChatFailure = parseSideChatFailureWake(flags)
    const choices = parseWorkChoices(flags)
    if (choices) {
      await onNewEnoughHost(setWorkChoices(ctx, choices))
      return
    }
    const updates =
      wakeHomeOnSideChatFailure === undefined
        ? { setupEdit: parseBotSetSetupEdit(flags) }
        : { wakeHomeOnSideChatFailure }
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    if (wakeHomeOnSideChatFailure !== undefined) {
      if (bot.shareViewer) {
        invalid('Only the owner can change whether a failed side chat wakes Home Chat.')
      }
      if (bot.wakeHomeOnSideChatFailure === undefined) {
        unsupportedSetting()
      }
    }
    const botToken = !client.isRemote ? readInjectedBotToken() : undefined
    const result = await onNewEnoughHost(
      callBots(client, 'bots.update', {
        botId: bot.id,
        ...(botToken ? { botToken } : {}),
        updates
      })
    )
    if (wakeHomeOnSideChatFailure !== undefined) {
      if (result.result.bot.wakeHomeOnSideChatFailure !== wakeHomeOnSideChatFailure) {
        unsupportedSetting()
      }
      printResult(
        result,
        json,
        ({ bot: updated }) =>
          `Wake Home Chat on failure is ${wakeHomeOnSideChatFailure ? 'on' : 'off'} for ${updated.name}.`
      )
      return
    }
    printResult(result, json, ({ bot: updated }) => {
      const model = updated.launch?.model ?? 'the default model'
      const effort = updated.launch?.options?.effort
      return `Updated ${updated.name}'s default for future chats and automations to ${updated.agent} with ${model}${effort ? ` (effort ${effort})` : ''}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
    })
  }
}
