import { BOT_AGENTS, BOT_HELD_BACK_AGENTS, isBotAgent, type Bot } from '../../shared/bot-types'
import {
  BotWorkerFallbackPolicySchema,
  type BotWorkerFallbackPolicy
} from '../../shared/bots/core/bot-worker-fallback'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BotSetupEditSchema, type BotSetupEdit } from '../../shared/rpc-contract/bots-params'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'

const defaultToNull = (value: string) => (value.toLowerCase() === 'default' ? null : value)
function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

function parseBotSetSetupEdit(flags: Map<string, string | boolean>): BotSetupEdit {
  const rawAgent = getPresentNonBlankStringFlag(flags, 'agent')
  const rawModel = getPresentNonBlankStringFlag(flags, 'model')
  const rawEffort = getPresentNonBlankStringFlag(flags, 'effort')
  if (rawAgent === undefined && rawModel === undefined && rawEffort === undefined) {
    invalid('Pass --agent, --model, --effort, or a combination.')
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

function parseWorkerFallbackFlag(raw: string): BotWorkerFallbackPolicy | null {
  if (raw.trim().toLowerCase() === 'off') {
    return null
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(raw)
  } catch {
    invalid(
      'Invalid --worker-fallback JSON. Pass off or a JSON object with enabled and candidates.'
    )
  }
  const parsed = BotWorkerFallbackPolicySchema.safeParse(parsedJson)
  if (!parsed.success) {
    invalid(parsed.error.issues[0]?.message ?? 'Invalid --worker-fallback policy.')
  }
  return parsed.data
}

const isUnsupportedSetupEditError = (error: unknown) =>
  error instanceof RuntimeClientError &&
  error.code === 'invalid_argument' &&
  /unrecognized key.*setupEdit/i.test(error.message)

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async ({ flags, client, json }) => {
    const rawWorkerFallback = getPresentNonBlankStringFlag(flags, 'worker-fallback')
    const hasSetupFlags =
      getPresentNonBlankStringFlag(flags, 'agent') !== undefined ||
      getPresentNonBlankStringFlag(flags, 'model') !== undefined ||
      getPresentNonBlankStringFlag(flags, 'effort') !== undefined
    if (!hasSetupFlags && rawWorkerFallback === undefined) {
      invalid('Pass --agent, --model, --effort, --worker-fallback, or a combination.')
    }
    const setupEdit = hasSetupFlags ? parseBotSetSetupEdit(flags) : undefined
    const workerFallback =
      rawWorkerFallback !== undefined ? parseWorkerFallbackFlag(rawWorkerFallback) : undefined
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const botToken = !client.isRemote ? readInjectedBotToken() : undefined
    const updates = {
      ...(setupEdit ? { setupEdit } : {}),
      ...(rawWorkerFallback !== undefined ? { workerFallback } : {})
    }
    let result: Awaited<ReturnType<typeof callBots<{ bot: Bot }>>>
    try {
      result = await callBots<{ bot: Bot }>(client, 'bots.update', {
        botId: bot.id,
        ...(botToken ? { botToken } : {}),
        updates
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
    printResult(result, json, ({ bot: updated }) => {
      const parts: string[] = []
      if (setupEdit) {
        const model = updated.launch?.model ?? 'the default model'
        const effort = updated.launch?.options?.effort
        parts.push(
          `Updated ${updated.name}'s default for future chats and automations to ${updated.agent} with ${model}${effort ? ` (effort ${effort})` : ''}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
        )
      }
      if (rawWorkerFallback !== undefined) {
        const policy = updated.workerFallback
        parts.push(
          policy
            ? `Updated ${updated.name}'s worker quota-pool fallback (${policy.enabled ? 'enabled' : 'disabled'}, ${policy.candidates.length} candidate(s)).`
            : `Cleared ${updated.name}'s worker quota-pool fallback policy.`
        )
      }
      return parts.join(' ')
    })
  }
}
