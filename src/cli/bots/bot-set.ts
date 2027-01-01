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
  const tier = getPresentNonBlankStringFlag(flags, 'service-tier')
  if (tier !== undefined && !['priority', 'default', 'inherit'].includes(tier)) {
    invalid('Use priority, default or inherit for --service-tier.')
  }
  if ([rawAgent, rawModel, rawEffort, tier].every((value) => value === undefined)) {
    invalid(
      'Pass --agent, --model, --effort, --service-tier, or a combination; or --code-work, --questions.'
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
    ...(rawEffort !== undefined ? { effort: defaultToNull(rawEffort) } : {}),
    ...(tier !== undefined ? { serviceTier: tier === 'inherit' ? null : tier } : {})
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
      /unrecognized key.*(setupEdit|codeWork|questions|serviceTier)/i.test(error.message)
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

async function saveSetupEdit(
  client: HandlerContext['client'],
  botId: string,
  setupEdit: BotSetupEdit
) {
  const botToken = !client.isRemote ? readInjectedBotToken() : undefined
  const reply = await onNewEnoughHost(
    callBots(client, 'bots.update', {
      botId,
      ...(botToken ? { botToken } : {}),
      updates: { setupEdit }
    })
  )
  const { bot } = reply.result
  if (
    setupEdit.serviceTier !== undefined &&
    (bot.id !== botId ||
      bot.agent !== 'codex' ||
      (bot.launch?.options?.serviceTier ?? null) !== setupEdit.serviceTier)
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'The host did not confirm the requested tier.'
    )
  }
  return reply
}

// Resolve every ID on this host before making any writes. Each save uses the single-bot RPC,
// so caller checks and catalog validation still run against that bot's current setup.
async function setCodexDefaults(
  { flags, client, json }: HandlerContext,
  rawIds: string,
  setupEdit: BotSetupEdit
): Promise<void> {
  if (flags.has('bot') || flags.has('agent') || setupEdit.serviceTier === undefined) {
    invalid('Pass --bot-ids with --service-tier, without --bot or --agent.')
  }
  const ids = rawIds.split(',').map((id) => id.trim())
  if (ids.some((id) => !id) || new Set(ids).size !== ids.length) {
    invalid('Pass unique, non-empty bot IDs separated by commas.')
  }
  const roster = await callBots(client, 'bots.list')
  const available = new Map(roster.result.bots.map((b) => [b.id, b] as const))
  const targets = ids.map((id) => {
    const bot = available.get(id)
    if (!bot || bot.agent !== 'codex') {
      invalid(`Expected a Codex bot on this host: ${id}`)
    }
    return bot
  })
  const describe = (bot: Pick<(typeof targets)[number], 'id' | 'name' | 'launch'>) => ({
    id: bot.id,
    name: bot.name,
    model: bot.launch?.model ?? null,
    effort: bot.launch?.options?.effort ?? null,
    serviceTier: bot.launch?.options?.serviceTier ?? null
  })
  if (flags.has('dry-run')) {
    const result = { dryRun: true, current: targets.map(describe), requested: setupEdit }
    printResult({ ...roster, result }, json, (plan) => JSON.stringify(plan, null, 2))
    return
  }
  const saved: ReturnType<typeof describe>[] = []
  for (const bot of targets) {
    try {
      const reply = await saveSetupEdit(client, bot.id, setupEdit)
      saved.push(describe(reply.result.bot))
    } catch (error) {
      const completed = saved.map((row) => row.id).join(', ') || 'none'
      const reason = error instanceof Error ? error.message : 'Unknown update result'
      throw new RuntimeClientError(
        error instanceof RuntimeClientError ? error.code : 'internal_error',
        `Stopped at ${bot.id}: ${reason}. Confirmed IDs: ${completed}. Check the stopped bot before retrying.`,
        { saved, unconfirmed: bot.id, unattempted: ids.slice(saved.length + 1) }
      )
    }
  }
  printResult({ ...roster, result: { saved } }, json, ({ saved: rows }) =>
    rows
      .map((r) => `${r.name} (${r.id}): saved Codex tier ${r.serviceTier ?? 'inherit'}`)
      .join('\n')
  )
}

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async (ctx) => {
    const { flags, client, json } = ctx
    const ids = getPresentNonBlankStringFlag(flags, 'bot-ids')
    const choices = parseWorkChoices(flags)
    if (choices && (ids !== undefined || flags.has('service-tier') || flags.has('dry-run'))) {
      invalid('Set launch defaults separately from --code-work and --questions.')
    }
    if (choices) {
      await onNewEnoughHost(setWorkChoices(ctx, choices))
      return
    }
    if (flags.has('all-bots') || (flags.has('dry-run') && ids === undefined)) {
      invalid('Use --bot-ids to preview or set launch choices for multiple bots.')
    }
    const setupEdit = parseBotSetSetupEdit(flags)
    if (ids !== undefined) {
      return setCodexDefaults(ctx, ids, setupEdit)
    }
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const result = await saveSetupEdit(client, bot.id, setupEdit)
    printResult(result, json, ({ bot: updated }) => {
      const tier =
        setupEdit.serviceTier === undefined
          ? ''
          : ` (tier ${updated.launch?.options?.serviceTier ?? 'inherit'})`
      const model = updated.launch?.model ?? 'the default model'
      const effort = updated.launch?.options?.effort
      return `Updated ${updated.name}'s default for future chats and automations to ${updated.agent} with ${model}${effort ? ` (effort ${effort})` : ''}${tier}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
    })
  }
}
