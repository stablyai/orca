import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import {
  BOT_AGENTS,
  BOT_HELD_BACK_AGENTS,
  BOT_MAX_BOUND_PROJECTS,
  isBotAgent
} from '../../shared/bot-types'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  BOT_WORK_CHOICE_NAMES,
  type BotWorkChoicesEdit,
  BotWorkChoicesEditSchema
} from '#shared/bots/settings/bot-work-choices'
import { BotSetupEditSchema, type BotSetupEdit } from '../../shared/rpc-contract/bots-params'
import {
  getPresentNonBlankRepeatedStringFlag,
  getPresentNonBlankStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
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
    invalid('Pass --agent, --model, --effort, or a combination; or --code-work, --questions.')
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

/** An older host refuses a key it does not know; the rest of the command never reached it. */
async function onNewEnoughHost<T>(write: Promise<T>): Promise<T> {
  try {
    return await write
  } catch (error) {
    if (
      error instanceof RuntimeClientError &&
      error.code === 'invalid_argument' &&
      /unrecognized key.*(setupEdit|codeWork|questions|projectIds)/i.test(error.message)
    ) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'The host running this bot is on an older Orca build that does not support this setting yet. Update Orca on that host and try again.'
      )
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

/** `--project <id>` repeated, or `--project none` to clear; null when the flag is absent. */
function parseBotProjectBinding(flags: Map<string, string | boolean>): string[] | null {
  if (!flags.has('project')) {
    return null
  }
  for (const other of ['agent', 'model', 'effort', 'code-work', 'questions', 'all-bots']) {
    if (flags.has(other)) {
      invalid(
        'Set --project on its own, not with --agent, --model, --effort, --code-work, --questions or --all-bots.'
      )
    }
  }
  const raw = getPresentNonBlankRepeatedStringFlag(flags, 'project')
  if (raw.length === 0) {
    invalid('Pass a Project id with --project, or --project none to clear it.')
  }
  const clearing = raw.filter((value) => value.toLowerCase() === 'none')
  if (clearing.length > 0) {
    if (raw.length > 1) {
      invalid('--project none cannot be combined with Project ids.')
    }
    return []
  }
  const seen = new Set<string>()
  for (const id of raw) {
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
  }
  if (seen.size > BOT_MAX_BOUND_PROJECTS) {
    invalid(`A bot can be bound to at most ${BOT_MAX_BOUND_PROJECTS} Projects.`)
  }
  return [...seen]
}

async function setProjectBinding(
  { flags, client, json }: HandlerContext,
  projectIds: string[]
): Promise<void> {
  const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
  const botToken = !client.isRemote ? readInjectedBotToken() : undefined
  const updates =
    projectIds.length === 0
      ? { projectId: null }
      : projectIds.length === 1
        ? { projectId: projectIds[0] }
        : { projectIds }
  const result = await onNewEnoughHost(
    callBots(client, 'bots.update', {
      botId: bot.id,
      ...(botToken ? { botToken } : {}),
      updates
    })
  )
  printResult(result, json, ({ bot: updated }) => {
    const bound = updated.projectIds?.length
      ? updated.projectIds
      : updated.projectId
        ? [updated.projectId]
        : []
    return bound.length === 0
      ? `Cleared ${updated.name}'s bound Project. It runs standalone in its home folder again.`
      : `Bound ${updated.name} to ${bound.length === 1 ? 'Project' : 'Projects'} ${bound.join(', ')}.`
  })
}

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async (ctx) => {
    const { flags, client, json } = ctx
    const projectIds = parseBotProjectBinding(flags)
    if (projectIds !== null) {
      await setProjectBinding(ctx, projectIds)
      return
    }
    const choices = parseWorkChoices(flags)
    if (choices) {
      await onNewEnoughHost(setWorkChoices(ctx, choices))
      return
    }
    const setupEdit = parseBotSetSetupEdit(flags)
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const botToken = !client.isRemote ? readInjectedBotToken() : undefined
    const result = await onNewEnoughHost(
      callBots(client, 'bots.update', {
        botId: bot.id,
        ...(botToken ? { botToken } : {}),
        updates: { setupEdit }
      })
    )
    printResult(result, json, ({ bot: updated }) => {
      const model = updated.launch?.model ?? 'the default model'
      const effort = updated.launch?.options?.effort
      return `Updated ${updated.name}'s default for future chats and automations to ${updated.agent} with ${model}${effort ? ` (effort ${effort})` : ''}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
    })
  }
}
