import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import type { Project } from '#shared/project/project-types'
import { BOT_AGENTS, BOT_MAX_BOUND_PROJECTS } from '../../shared/bot-types'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  BOT_WORK_CHOICE_NAMES,
  type BotWorkChoicesEdit,
  BotWorkChoicesEditSchema
} from '#shared/bots/settings/bot-work-choices'
import { codexModelProviderKey } from '#shared/agent-session/options/model-catalog/codex-provider-model'
import { BotSetupEditSchema, type BotSetupEdit } from '../../shared/rpc-contract/bots-params'
import {
  getPresentNonBlankRepeatedStringFlag,
  getPresentNonBlankStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveProjectId } from '../projects/project-selector'
import { resolveBotAgentId } from './bot-agent-id'
import { callBots, findBot } from './bot-client'
import { readCallerBot } from './caller-bot'

const defaultToNull = (value: string) => (value.toLowerCase() === 'default' ? null : value)
function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

async function parseBotSetSetupEdit({
  flags,
  client
}: Pick<HandlerContext, 'flags' | 'client'>): Promise<BotSetupEdit> {
  const rawAgent = getPresentNonBlankStringFlag(flags, 'agent')
  const rawModel = getPresentNonBlankStringFlag(flags, 'model')
  const rawEffort = getPresentNonBlankStringFlag(flags, 'effort')
  if (rawAgent === undefined && rawModel === undefined && rawEffort === undefined) {
    invalid('Pass --agent, --model, --effort, or a combination; or --code-work, --questions.')
  }
  if (rawAgent === 'bot') {
    invalid(`--agent bot is only for bot automations; pass one of: ${BOT_AGENTS.join(', ')}.`)
  }
  const parsed = BotSetupEditSchema.safeParse({
    ...(rawAgent !== undefined ? { agent: await resolveBotAgentId(client, rawAgent) } : {}),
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
  const raw = getPresentNonBlankRepeatedStringFlag(flags, 'project').map((value) => value.trim())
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

/** Resolves each `--project` value (id or name) on the connected host; anything it cannot resolve fails. */
export async function resolveBotProjectBinding(
  client: HandlerContext['client'],
  projectIds: string[]
): Promise<string[]> {
  if (projectIds.length === 0) {
    return projectIds
  }
  let projects: Project[]
  try {
    projects = (await client.call('project.list')).result.projects
  } catch {
    // Never guess a binding: an unvalidated id would save an invalid binding and clear secret grants.
    invalid(`Could not list the host's Projects to check --project, so nothing was changed.`)
  }
  const listed = new Set(projects.map((project) => project.id))
  return projectIds.map((value) => {
    const id = resolveProjectId(projects, value)
    if (!listed.has(id)) {
      invalid(`No Project matches "${value}"; pass a Project id, or --project none to clear it.`)
    }
    return id
  })
}

/** Sends the binding; an older host that cannot authorize the owner's terminal for it gets a clear "update" message. */
async function saveBotProjectBinding(
  client: HandlerContext['client'],
  botId: string,
  botToken: string | undefined,
  updates: { projectId: string | null } | { projectIds: string[] }
) {
  try {
    return await onNewEnoughHost(
      callBots(client, 'bots.update', {
        botId,
        ...(botToken ? { botToken } : {}),
        updates
      })
    )
  } catch (error) {
    if (
      !client.isRemote &&
      error instanceof RuntimeClientError &&
      error.code === 'invalid_argument' &&
      /Only your owner changes your Who can ask or permissions/i.test(error.message)
    ) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'The host running this bot is on an older Orca build that cannot authorize Project binding from this terminal. Update Orca on that host and try again.'
      )
    }
    throw error
  }
}

async function setProjectBinding(
  { flags, client, json }: HandlerContext,
  projectIds: string[]
): Promise<void> {
  const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
  const botToken = !client.isRemote ? readInjectedBotToken() : undefined
  const bound = await resolveBotProjectBinding(client, projectIds)
  const updates =
    bound.length === 0
      ? { projectId: null }
      : bound.length === 1
        ? { projectId: bound[0] }
        : { projectIds: bound }
  const result = await saveBotProjectBinding(client, bot.id, botToken, updates)
  printResult(result, json, ({ bot: updated }) => {
    const boundProjects = updated.projectIds?.length
      ? updated.projectIds
      : updated.projectId
        ? [updated.projectId]
        : []
    return boundProjects.length === 0
      ? `Cleared ${updated.name}'s bound Project. It runs standalone in its home folder again.`
      : `Bound ${updated.name} to ${boundProjects.length === 1 ? 'Project' : 'Projects'} ${boundProjects.join(', ')}.`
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
    if (flags.has('all-bots')) {
      invalid('--all-bots only goes with --code-work or --questions.')
    }
    const setupEdit = await parseBotSetSetupEdit(ctx)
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
      const codexProviderChanged =
        bot.agent === 'codex' &&
        updated.agent === 'codex' &&
        codexModelProviderKey(bot.launch?.model) !== codexModelProviderKey(updated.launch?.model)
      const openChats = codexProviderChanged
        ? 'Chats already started on another Codex provider stay on it; start a new chat to use this one.'
        : 'On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.'
      return `Updated ${updated.name}'s default for future chats and automations to ${updated.agent} with ${model}${effort ? ` (effort ${effort})` : ''}. ${openChats}`
    })
  }
}
