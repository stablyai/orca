// `orca bot model set|get`: the model a bot's new chats start on, stored on the bot's launch.
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { baseModelId } from '../../shared/agent-session/options/model-catalog/model-id-label'
import type { BotLaunch } from '../../shared/bots/bot-launch'
import type { Bot } from '../../shared/bot-types'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import { callBots, findBot } from './bot'

const CLOSE_MATCH_LIMIT = 5

// A `[1m]` window suffix names a different model than the plain id, so it must be matched exactly.
const CONTEXT_SUFFIX = /\[[^\]]*\]$/u

/** The model's id and label, matched the way a person names it: case, punctuation and version dots ignored. */
function modelKey(value: string): string {
  return value
    .toLowerCase()
    .replace(CONTEXT_SUFFIX, '')
    .replace(/[^a-z0-9]+/gu, '')
}

function sameName(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase()
}

function modelMatches(requested: string, model: AgentSessionModelOption): boolean {
  if (sameName(requested, model.id) || sameName(requested, model.label)) {
    return true
  }
  // A requested window variant only matches its exact id, never the plain id beside it.
  if (CONTEXT_SUFFIX.test(requested.trim())) {
    return false
  }
  const key = modelKey(requested)
  return (
    key === modelKey(model.id) ||
    key === modelKey(model.label) ||
    baseModelId(requested) === baseModelId(model.id)
  )
}

/** The models closest to a name that matched none, by the words its id and label share with it. */
export function closeModelMatches(
  requested: string,
  models: readonly AgentSessionModelOption[],
  limit = CLOSE_MATCH_LIMIT
): AgentSessionModelOption[] {
  const words = new Set(
    requested
      .toLowerCase()
      .split(/[^a-z0-9]+/u)
      .filter(Boolean)
  )
  const scored = models
    .map((model) => {
      const haystack = `${model.id} ${model.label}`.toLowerCase()
      const score = [...words].reduce((sum, word) => (haystack.includes(word) ? sum + 1 : sum), 0)
      return { model, score }
    })
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score)
  return scored.slice(0, limit).map((entry) => entry.model)
}

/** The listed model `requested` names, or the models close to it when none does. */
export function matchListedModel(
  requested: string,
  models: readonly AgentSessionModelOption[]
): { model: AgentSessionModelOption } | { closeMatches: AgentSessionModelOption[] } {
  const model =
    models.find((entry) => entry.id === requested) ??
    models.find((entry) => modelMatches(requested, entry))
  return model ? { model } : { closeMatches: closeModelMatches(requested, models) }
}

/** The launch a set makes: a new model starts that model's options afresh; the same model keeps them. */
export function launchWithModel(
  previous: BotLaunch | undefined,
  model: string,
  effort: string | undefined
): BotLaunch {
  const sameModel = previous?.model === model
  const options: Record<string, string> = sameModel ? { ...previous?.options } : {}
  if (effort !== undefined) {
    options.effort = effort
  }
  return {
    model,
    ...(Object.keys(options).length > 0 ? { options } : {})
  }
}

export function formatBotModel(name: string, launch: BotLaunch | undefined): string {
  const model = launch?.model ?? 'the chat default'
  const effort = launch?.options?.effort
  return `${name}: model ${model}${effort ? ` (effort ${effort})` : ''}`
}

function formatModelList(models: readonly AgentSessionModelOption[]): string {
  return models.map((model) => model.id).join(', ')
}

function unknownModelError(
  bot: { name: string; agent: string },
  requested: string,
  closeMatches: readonly AgentSessionModelOption[],
  models: readonly AgentSessionModelOption[]
): RuntimeClientError {
  const hint =
    closeMatches.length > 0
      ? `Did you mean: ${formatModelList(closeMatches)}?`
      : `Known models: ${formatModelList(models)}`
  return new RuntimeClientError(
    'invalid_argument',
    `Unknown model "${requested}" for ${bot.name} (${bot.agent}). ${hint}`
  )
}

/** The host's listed models for an agent, or null when the host is older or has no catalog. */
async function readModelCatalog(
  client: RuntimeClient,
  agent: string
): Promise<AgentSessionModelOption[] | null> {
  try {
    const response = await client.call<{ models?: AgentSessionModelOption[] }>(
      'agentSession.modelCatalog',
      { agent, savedOnly: true }
    )
    return Array.isArray(response.result.models) ? response.result.models : null
  } catch {
    return null
  }
}

export const BOT_MODEL_HANDLERS: Record<string, CommandHandler> = {
  'bot model set': async ({ flags, client, json }) => {
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const requested = getRequiredStringFlag(flags, 'model')
    const effort = getOptionalStringFlag(flags, 'effort')
    const models = await readModelCatalog(client, bot.agent)
    let model = requested
    if (models && models.length > 0) {
      const matched = matchListedModel(requested, models)
      if ('closeMatches' in matched) {
        throw unknownModelError(bot, requested, matched.closeMatches, models)
      }
      model = matched.model.id
      const efforts = matched.model.efforts.map((choice) => choice.value)
      // Unknown effort metadata does not show that an effort is unsupported.
      const effortsKnown = matched.model.effortsKnown !== false
      if (effort !== undefined && effortsKnown && efforts.length === 0) {
        throw new RuntimeClientError(
          'invalid_argument',
          `${matched.model.id} has no effort setting, so --effort does not apply.`
        )
      }
      if (effort !== undefined && effortsKnown && !efforts.includes(effort)) {
        throw new RuntimeClientError(
          'invalid_argument',
          `Unknown effort "${effort}" for ${matched.model.id}. Choose one of: ${efforts.join(', ')}`
        )
      }
    }
    const previous = bot.launch
    const launch = launchWithModel(previous, model, effort)
    const result = await callBots<{ bot: Bot }>(client, 'bots.update', {
      botId: bot.id,
      updates: { launch }
    })
    printResult(result, json, () => {
      const before = previous?.model ?? 'the chat default'
      const after = formatBotModel(bot.name, launch)
      return `${after} (was ${before})`
    })
  },
  'bot model get': async ({ flags, client, json }) => {
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const result = { bot: bot.name, launch: bot.launch ?? null }
    printResult({ id: 'local', ok: true, result, _meta: { runtimeId: 'local' } }, json, () =>
      formatBotModel(bot.name, bot.launch)
    )
  }
}
