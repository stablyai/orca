import { BOT_AGENTS, isBotAgent, type Bot, type BotAgent } from '../../shared/bot-types'
import { botLaunchFromChoices, type BotLaunch } from '../../shared/bots/chats/bot-launch'
import type { AgentSessionModelCatalogResult } from '../../shared/agent-session/agent-session-wire'
import {
  findCatalogModel,
  findCatalogOption,
  getAgentSessionOptionLaunchCatalog
} from '../../shared/agent-session/options/agent-session-option-catalog'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { getOptionalStringFlag } from '../arguments/flags'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

function modelOptionEfforts(row: AgentSessionModelOption): string[] {
  return [
    ...new Set(
      [
        ...row.efforts.map((choice) => choice.value),
        ...(row.chatEfforts?.map((c) => c.value) ?? [])
      ]
        .map((value) => value.trim())
        .filter(Boolean)
    )
  ]
}

/** Validates `--effort` against Orca's live model catalog (or static launch catalog fallback). */
export async function validateBotModelEffort(
  client: Pick<HandlerContext['client'], 'call'>,
  args: { agent: BotAgent; model?: string; effort?: string }
): Promise<void> {
  if (args.effort === undefined) {
    return
  }
  const effort = args.effort.trim()
  if (!effort) {
    throw new RuntimeClientError('invalid_argument', 'Missing --effort value.')
  }
  const catalog = await client
    .call<AgentSessionModelCatalogResult>('agentSession.modelCatalog', {
      agent: args.agent,
      waitForListing: true
    })
    .then((response) => response.result)
    .catch(() => null)
  if (catalog && catalog.origin !== 'unknown' && catalog.models.length > 0) {
    if (args.model !== undefined) {
      const row = catalog.models.find(
        (candidate) => candidate.id === args.model || candidate.resolvedModel === args.model
      )
      if (row) {
        const allowed = modelOptionEfforts(row)
        if (allowed.length > 0) {
          if (!allowed.includes(effort)) {
            throw new RuntimeClientError(
              'invalid_argument',
              `Model "${args.model}" on ${args.agent} does not support effort "${effort}". Supported efforts: ${allowed.join(', ')}.`
            )
          }
          return
        }
        if (row.effortsKnown !== false) {
          throw new RuntimeClientError(
            'invalid_argument',
            `Model "${args.model}" on ${args.agent} does not support --effort.`
          )
        }
      }
    } else {
      const defaultRow = catalog.models.find((candidate) => candidate.isDefault)
      const defaultEfforts = defaultRow ? modelOptionEfforts(defaultRow) : []
      const allowed =
        defaultEfforts.length > 0
          ? defaultEfforts
          : [...new Set(catalog.models.flatMap(modelOptionEfforts))]
      if (allowed.length > 0) {
        if (!allowed.includes(effort)) {
          throw new RuntimeClientError(
            'invalid_argument',
            `Agent ${args.agent} does not support effort "${effort}"${defaultRow ? ` on default model "${defaultRow.id}"` : ''}. Supported efforts: ${allowed.join(', ')}.`
          )
        }
        return
      }
    }
  }
  const staticCatalog = getAgentSessionOptionLaunchCatalog(args.agent)
  if (!staticCatalog) {
    return
  }
  const modelRow = args.model
    ? findCatalogModel(staticCatalog, args.model)
    : staticCatalog.models.find((candidate) => candidate.isDefault)
  const option =
    findCatalogOption(modelRow, 'effort') ??
    staticCatalog.unknownModelOptions?.find((candidate) => candidate.id === 'effort')
  if (option?.kind.type === 'select' && option.kind.choices.length > 0) {
    const allowed = option.kind.choices.map((choice) => choice.value).filter(Boolean)
    if (!allowed.includes(effort)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Agent ${args.agent}${args.model ? ` model "${args.model}"` : ''} does not support effort "${effort}". Supported efforts: ${allowed.join(', ')}.`
      )
    }
  }
}

export type BotLaunchUpdateResult = {
  targetAgent: BotAgent
  targetModel?: string
  targetEffort?: string
  hasLaunchMutation: boolean
  launchUpdate: BotLaunch | null
}

/** Computes next bot `launch` object preserving or resetting options across agent/model/effort edits. */
export function computeBotLaunchUpdate(
  bot: Pick<Bot, 'agent' | 'launch'>,
  input: { agent?: BotAgent; model?: string; effort?: string; clearEffort?: boolean }
): BotLaunchUpdateResult {
  const targetAgent = input.agent ?? bot.agent
  const agentChanged = input.agent !== undefined && input.agent !== bot.agent
  const hasLaunchMutation =
    input.agent !== undefined ||
    input.model !== undefined ||
    input.effort !== undefined ||
    input.clearEffort === true

  if (!hasLaunchMutation) {
    return {
      targetAgent,
      targetModel: bot.launch?.model,
      targetEffort: bot.launch?.options?.effort,
      hasLaunchMutation: false,
      launchUpdate: bot.launch ?? null
    }
  }

  const targetModel = agentChanged ? input.model : (input.model ?? bot.launch?.model)
  const modelChanged =
    agentChanged || (input.model !== undefined && input.model !== bot.launch?.model)
  const options: Record<string, string> = modelChanged ? {} : { ...bot.launch?.options }
  if (input.clearEffort) {
    delete options.effort
  } else if (input.effort !== undefined) {
    options.effort = input.effort
  }
  const nextLaunch = botLaunchFromChoices({
    ...(targetModel ? { model: targetModel } : {}),
    options
  })
  return {
    targetAgent,
    targetModel: nextLaunch?.model ?? targetModel,
    targetEffort: nextLaunch?.options?.effort,
    hasLaunchMutation: true,
    launchUpdate: nextLaunch ?? null
  }
}

/** Formats optional `model` + `effort` suffix for CLI output (` (model@effort)` / ` (model)` / ` (@effort)`). */
export function formatLaunchSpecSuffix(model?: string, effort?: string): string {
  if (model && effort) {
    return ` (${model}@${effort})`
  }
  if (model) {
    return ` (${model})`
  }
  if (effort) {
    return ` (@${effort})`
  }
  return ''
}

/** Validates `--effort` for `orchestration send --chat new`, resolving the target bot's defaults when `--agent` is omitted. */
export async function validateSendChatEffort(
  client: Pick<HandlerContext['client'], 'call'>,
  input: { to?: string; agent?: string; model?: string; effort?: string }
): Promise<void> {
  if (input.effort === undefined) {
    return
  }
  if (input.agent !== undefined && isBotAgent(input.agent)) {
    await validateBotModelEffort(client, {
      agent: input.agent,
      model: input.model,
      effort: input.effort
    })
    return
  }
  if (!input.to?.startsWith('bot:')) {
    return
  }
  const selector = input.to.slice('bot:'.length).trim()
  const key = selector.toLowerCase()
  const bots = await client
    .call<RpcResultByMethod['bots.list']>('bots.list')
    .then((response) => response.result.bots)
    .catch(() => null)
  const matched = bots?.find((entry) => entry.id === selector || entry.name.toLowerCase() === key)
  if (!matched) {
    return
  }
  await validateBotModelEffort(client, {
    agent: matched.agent,
    model: input.model ?? matched.launch?.model,
    effort: input.effort
  })
}

/** Validates `--agent`/`--model`/`--effort` overrides on `orchestration send` and returns normalized params. */
export async function readNewChatSendOverrides(
  client: Pick<HandlerContext['client'], 'call'>,
  flags: HandlerContext['flags'],
  to: string | undefined
): Promise<{
  chat: string | undefined
  agent?: string
  model?: string
  effort?: string
  on: string | undefined
  onClient: string | undefined
}> {
  const chat = getOptionalStringFlag(flags, 'chat')
  const agent = getOptionalStringFlag(flags, 'agent')
  const model = getOptionalStringFlag(flags, 'model')
  const effort = getOptionalStringFlag(flags, 'effort')
  if ((agent !== undefined || model !== undefined || effort !== undefined) && chat !== 'new') {
    throw new RuntimeClientError(
      'invalid_argument',
      '--agent, --model, and --effort require --chat new.'
    )
  }
  const on = getOptionalStringFlag(flags, 'on')
  const onClient = getOptionalStringFlag(flags, 'on-client')
  if (
    (agent !== undefined || model !== undefined || effort !== undefined) &&
    (on !== undefined || onClient !== undefined)
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--agent, --model, and --effort are only supported for local bot chats.'
    )
  }
  if (agent !== undefined && !isBotAgent(agent)) {
    throw new RuntimeClientError('invalid_argument', `--agent is one of: ${BOT_AGENTS.join(', ')}`)
  }
  await validateSendChatEffort(client, { to, agent, model, effort })
  return {
    chat,
    ...(agent !== undefined ? { agent } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
    on,
    onClient
  }
}
