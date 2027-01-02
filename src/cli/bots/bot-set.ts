import { sharedPrimaryEdit, sharedPrimaryFollowers } from '#shared/bots/settings/bot-shared-primary'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import { BOT_AGENTS, type Bot } from '../../shared/bot-types'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  BOT_WORK_CHOICE_NAMES,
  type BotWorkChoicesEdit,
  BotWorkChoicesEditSchema
} from '#shared/bots/settings/bot-work-choices'
import { codexModelProviderKey } from '#shared/agent-session/options/model-catalog/codex-provider-model'
import { BotSetupEditSchema, type BotSetupEdit } from '../../shared/rpc-contract/bots-params'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveBotAgentId } from './bot-agent-id'
import { callBots, findBot } from './bot-client'
import { readCallerBot } from './caller-bot'
import { formatBotFallbackLine, formatBotShow } from './bot-fallback-format'
import {
  BOT_FALLBACK_HOST_TOO_OLD,
  botFallbackFields,
  botFallbackMode,
  botOwnFallbackEntries,
  isUnsupportedBotFallbackMessage,
  effectiveBotFallbackEntries,
  parseBotFallbackAgents
} from '#shared/bots/bot-fallback-agents'
import type { SharedFallbackAgentsSettings } from '#shared/bots/fallback/shared-fallback-agents'
import { readSharedFallbackEntries } from '#shared/bots/fallback/fallback-agent-entries'
import {
  FALLBACK_ENTRY_SYNTAX,
  formatFallbackEntry
} from '#shared/bots/fallback/fallback-agent-entry-spec'

const defaultToNull = (value: string) => (value.toLowerCase() === 'default' ? null : value)
function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

type BotSetFallback = Pick<Bot, 'fallbackMode' | 'fallbackAgents' | 'fallbackEntries'>

function parseBotSetFallback(flags: Map<string, string | boolean>): BotSetFallback | undefined {
  const raw = flags.get('fallback')
  if (raw === undefined) {
    return undefined
  }
  if (typeof raw !== 'string') {
    invalid(
      `--fallback takes shared, none, or an ordered, comma-separated list of ${FALLBACK_ENTRY_SYNTAX}.`
    )
  }
  const parsed = parseBotFallbackAgents(raw)
  if ('error' in parsed) {
    invalid(
      parsed.unknown !== undefined
        ? `Bots can't run on ${parsed.unknown}; use --fallback with shared, none, or agents from: ${BOT_AGENTS.join(', ')}.`
        : `--fallback: ${parsed.error}`
    )
  }
  if (parsed.mode !== 'own') {
    return { fallbackMode: parsed.mode }
  }
  const { fallbackAgents, fallbackEntries } = botFallbackFields('own', parsed.entries)
  // Agent names alone still reach an older host; only models need the newer field.
  return {
    fallbackMode: 'own',
    fallbackAgents: fallbackAgents ?? [],
    ...(fallbackEntries ? { fallbackEntries } : {})
  }
}

/** The host's shared fallback settings, or null when it does not report a list (an older host). */
async function readSharedFallback(
  client: HandlerContext['client']
): Promise<SharedFallbackAgentsSettings | null> {
  try {
    const response = await client.call<RpcResultByMethod['settings.get']>('settings.get')
    const settings = response.result?.settings
    return Array.isArray(settings?.sharedFallbackAgents) ? settings : null
  } catch {
    return null
  }
}

async function parseBotSetSetupEdit({
  flags,
  client
}: Pick<HandlerContext, 'flags' | 'client'>): Promise<BotSetupEdit | undefined> {
  const rawAgent = getPresentNonBlankStringFlag(flags, 'agent')
  const rawModel = getPresentNonBlankStringFlag(flags, 'model')
  const rawEffort = getPresentNonBlankStringFlag(flags, 'effort')
  if (rawAgent === undefined && rawModel === undefined && rawEffort === undefined) {
    if (flags.has('fallback')) {
      return undefined
    }
    invalid(
      'Pass --agent, --model, --effort, --fallback, or a combination; or --code-work, --questions.'
    )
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
      /unrecognized key.*(setupEdit|codeWork|questions)/i.test(error.message)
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
  if (['agent', 'model', 'effort', 'fallback'].some((flag) => flags.has(flag))) {
    invalid('Set --code-work and --questions apart from --agent, --model, --effort and --fallback.')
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

const isUnsupportedFallbackError = (error: unknown) =>
  error instanceof RuntimeClientError &&
  error.code === 'invalid_argument' &&
  isUnsupportedBotFallbackMessage(error.message)

async function setSharedPrimary({ flags, client, json }: HandlerContext) {
  if (flags.has('bot') || flags.has('fallback')) {
    invalid('Set the shared model separately from --bot and --fallback.')
  }
  const choice = await parseBotSetSetupEdit({ flags, client })
  const clear = choice?.model === null && !choice.agent && choice.effort === undefined
  const setup =
    choice?.agent && choice.model
      ? {
          agent: choice.agent,
          launch: {
            model: choice.model,
            ...(choice.effort ? { options: { effort: choice.effort } } : {})
          }
        }
      : null
  if (!clear && !setup) {
    invalid('Pass --agent and --model, or --model default to restore previous choices.')
  }
  const {
    result: { bots: listed }
  } = await callBots(client, 'bots.list')
  const bots = listed.filter((bot) => bot.belongsTo === undefined)
  const selected = sharedPrimaryFollowers(bots, flags.has('include-overrides'))
  if (!bots.some((bot) => !bot.deleting) || (!clear && !selected.size)) {
    invalid('No eligible bots. Use --include-overrides to include bots outside the shared group.')
  }
  const preview = !flags.has('apply')
  const reply = await callBots(
    client,
    'bots.setSharedPrimary',
    sharedPrimaryEdit(bots, setup, selected, preview)
  )
  printResult(reply, json, ({ changed, unsynced = [] }) => {
    if (!changed.length) {
      return 'No changes.'
    }
    if (preview) {
      return `Would change: ${changed.join(', ')}. Switching providers may send messages and context to another provider. Repeat with --apply to save.`
    }
    const reasons = {
      host_unavailable: 'Existing chats did not sync because the chat host was unavailable.',
      failed: 'Existing chats could not finish syncing.',
      superseded: 'A newer choice replaced this one.'
    }
    return [
      `Saved: ${changed.join(', ')}.`,
      ...unsynced.map(({ name, reason }) => `${name}: ${reasons[reason]}`)
    ].join('\n')
  })
}

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot show': async ({ flags, client, json }) => {
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const shared = await readSharedFallback(client)
    const effective =
      shared === null && botFallbackMode(bot) === 'shared'
        ? null
        : effectiveBotFallbackEntries(bot, shared)
    console.log(
      json
        ? JSON.stringify(
            {
              ok: true,
              result: {
                id: bot.id,
                name: bot.name,
                agent: bot.agent,
                sharedPrimary: Boolean(bot.beforeSharedPrimary),
                launch: bot.launch,
                fallbackMode: botFallbackMode(bot),
                fallbackAgents: bot.fallbackAgents ?? [],
                fallbackEntries: botOwnFallbackEntries(bot),
                sharedFallbackAgents: shared ? (shared.sharedFallbackAgents ?? []) : null,
                sharedFallbackEntries: shared ? readSharedFallbackEntries(shared) : null,
                effectiveFallbackAgents: effective?.map(formatFallbackEntry) ?? null,
                effectiveFallbackEntries: effective,
                lastFallback: bot.lastFallback ?? null
              }
            },
            null,
            2
          )
        : formatBotShow(bot, shared)
    )
  },
  'bot set': async (ctx) => {
    const { flags, client, json } = ctx
    const choices = parseWorkChoices(flags)
    if (flags.has('all-bots') && !choices) {
      return setSharedPrimary(ctx)
    }
    if (flags.has('apply') || flags.has('include-overrides')) {
      invalid('Use these flags only with --all-bots and a model.')
    }
    if (choices) {
      await onNewEnoughHost(setWorkChoices(ctx, choices))
      return
    }
    const fallback = parseBotSetFallback(flags)
    const setupEdit = await parseBotSetSetupEdit(ctx)
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const botToken = !client.isRemote ? readInjectedBotToken() : undefined
    const result = await onNewEnoughHost(
      callBots(client, 'bots.update', {
        botId: bot.id,
        ...(botToken ? { botToken } : {}),
        updates: {
          ...(setupEdit ? { setupEdit } : {}),
          ...fallback
        }
      }).catch((error: unknown) => {
        if (isUnsupportedFallbackError(error)) {
          throw new RuntimeClientError('incompatible_runtime', BOT_FALLBACK_HOST_TOO_OLD)
        }
        throw error
      })
    )
    const shared = fallback ? await readSharedFallback(client) : null
    printResult(result, json, ({ bot: updated }) => {
      if (!setupEdit) {
        return `Updated ${updated.name}'s ${formatBotFallbackLine(updated, shared)}`
      }
      const model = updated.launch?.model ?? 'the default model'
      const effort = updated.launch?.options?.effort
      const fallbackLine = fallback ? ` ${formatBotFallbackLine(updated, shared)}` : ''
      const codexProviderChanged =
        bot.agent === 'codex' &&
        updated.agent === 'codex' &&
        codexModelProviderKey(bot.launch?.model) !== codexModelProviderKey(updated.launch?.model)
      const openChats = codexProviderChanged
        ? 'Chats already started on another Codex provider stay on it; start a new chat to use this one.'
        : 'On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.'
      return `Updated ${updated.name}'s default for future chats and automations to ${updated.agent} with ${model}${effort ? ` (effort ${effort})` : ''}. ${openChats}${fallbackLine}`
    })
  }
}
