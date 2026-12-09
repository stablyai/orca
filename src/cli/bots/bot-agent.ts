import { createInterface } from 'node:readline/promises'
import {
  BOT_AGENTS,
  isBotAgent,
  type Bot,
  type BotAgent,
  type BotFallbackEntry
} from '../../shared/bot-types'
import {
  formatBotFallbackEntry,
  normalizeBotFallbackAgents,
  parseBotFallbackSpec
} from '../../shared/bots/bot-fallback'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { BotRosterEntry } from '../../shared/bot-roster'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import { callBots, findBot, type BotsListResult } from './bot'
import {
  computeBotLaunchUpdate,
  formatLaunchSpecSuffix,
  validateBotModelEffort
} from './bot-effort-validation'

function parseFallbackFlag(
  raw: string | undefined,
  clear: boolean,
  primaryAgent: BotAgent
): BotFallbackEntry[] | null | undefined {
  if (raw !== undefined && clear) {
    throw new RuntimeClientError('invalid_argument', 'Pass either --fallback or --clear-fallback.')
  }
  if (clear || (raw !== undefined && raw.trim() === '')) {
    return null
  }
  if (raw === undefined) {
    return undefined
  }
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  const parsed: BotFallbackEntry[] = []
  for (const part of parts) {
    try {
      const entry = parseBotFallbackSpec(part)
      if (entry.agent === primaryAgent) {
        throw new RuntimeClientError(
          'invalid_argument',
          `Fallback agents cannot include the primary agent (${primaryAgent}).`
        )
      }
      parsed.push(entry)
    } catch (error) {
      if (error instanceof RuntimeClientError) {
        throw error
      }
      throw new RuntimeClientError(
        'invalid_argument',
        error instanceof Error ? error.message : String(error)
      )
    }
  }
  const normalized = normalizeBotFallbackAgents(parsed, primaryAgent)
  return normalized.length > 0 ? normalized : null
}

export const BOT_AGENT_HANDLERS: Record<string, CommandHandler> = {
  'bot chat set-agent': async ({ flags, client, json }) => {
    const chatId = getRequiredStringFlag(flags, 'chat')
    const agent = getRequiredStringFlag(flags, 'agent')
    if (!isBotAgent(agent)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--agent is one of: ${BOT_AGENTS.join(', ')}`
      )
    }
    const model = getOptionalStringFlag(flags, 'model')
    const effort = getOptionalStringFlag(flags, 'effort')
    await validateBotModelEffort(client, { agent, model, effort })
    const bot = getOptionalStringFlag(flags, 'bot')
    const result = await callBots<{
      bot: string
      chatId: string
      sessionId: string
      agent: string
      model?: string
      effort?: string
    }>(client, 'bots.chat.setAgent', {
      ...callerChat(),
      ...(bot ? { bot } : {}),
      chatId,
      agent,
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {})
    })
    printResult(
      result,
      json,
      (value) =>
        `Switched chat ${value.chatId} on ${value.bot} to ${value.agent}${formatLaunchSpecSuffix(value.model, value.effort)}.`
    )
  },
  'bot agent show': async ({ flags, client, json }) => {
    const selector = getOptionalStringFlag(flags, 'bot')
    let targetId: string | undefined
    if (!selector) {
      const caller = callerChat()
      if (!caller.callerSessionId) {
        throw new RuntimeClientError('invalid_argument', 'Missing --bot <name>')
      }
      const roster = await client.call<{ bots: BotRosterEntry[] }>('bots.roster', {
        ...caller,
        withoutChats: true
      })
      const self = roster.result.bots.find((entry) => entry.self)
      if (!self) {
        throw new RuntimeClientError('invalid_argument', 'Missing --bot <name>')
      }
      targetId = self.id
    }
    const listResponse = await callBots<BotsListResult>(client, 'bots.list')
    const key = selector?.toLowerCase()
    const target = targetId
      ? listResponse.result.bots.find((entry) => entry.id === targetId)
      : (listResponse.result.bots.find((entry) => entry.id === selector) ??
        listResponse.result.bots.find((entry) => entry.name.toLowerCase() === key))
    if (!target) {
      throw new RuntimeClientError('invalid_argument', `No bot named ${selector ?? targetId}`)
    }
    const fallbackAgents = normalizeBotFallbackAgents(target.fallbackAgents, target.agent)
    const effort = target.launch?.options?.effort
    const payload = {
      bot: target.name,
      botId: target.id,
      agent: target.agent,
      ...(target.launch?.model ? { model: target.launch.model } : {}),
      ...(effort ? { effort } : {}),
      fallbackAgents
    }
    printResult({ ...listResponse, result: payload }, json, (value) =>
      [
        `${value.bot}  agent: ${value.agent}`,
        `  model: ${value.model ?? '(default)'}${value.effort ? ` (effort: ${value.effort})` : ''}`,
        `  fallback: ${value.fallbackAgents.length ? value.fallbackAgents.map(formatBotFallbackEntry).join(', ') : '(none)'}`
      ].join('\n')
    )
  },
  'bot agent set': async ({ flags, client, json }) => {
    const agent = getOptionalStringFlag(flags, 'agent')
    if (agent !== undefined && !isBotAgent(agent)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--agent is one of: ${BOT_AGENTS.join(', ')}`
      )
    }
    const model = getOptionalStringFlag(flags, 'model')
    const effort = getOptionalStringFlag(flags, 'effort')
    const clearEffort = flags.has('clear-effort')
    if (effort !== undefined && clearEffort) {
      throw new RuntimeClientError('invalid_argument', 'Pass either --effort or --clear-effort.')
    }
    const fallbackRaw = getOptionalStringFlag(flags, 'fallback')
    const clearFallback = flags.has('clear-fallback')
    if (
      agent === undefined &&
      model === undefined &&
      effort === undefined &&
      !clearEffort &&
      fallbackRaw === undefined &&
      !clearFallback
    ) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --agent, --model, --effort, or --fallback <agent[:model][@effort],...> (or --clear-fallback).'
      )
    }
    const selector = getOptionalStringFlag(flags, 'bot')
    const callerSessionId = readInjectedAgentSessionId()
    if (callerSessionId) {
      if (!agent || fallbackRaw !== undefined || clearFallback || clearEffort) {
        throw new RuntimeClientError(
          'invalid_argument',
          "Updating model/effort without --agent or updating fallback agents must be run from an owner shell, not from a bot's chat."
        )
      }
      await validateBotModelEffort(client, { agent, model, effort })
      const result = await callBots<{ offered: boolean; message: string }>(
        client,
        'bots.agent.setOffer',
        {
          callerSessionId,
          ...(selector ? { bot: selector } : {}),
          agent,
          ...(model !== undefined ? { model } : {}),
          ...(effort !== undefined ? { effort } : {})
        }
      )
      printResult(result, json, (value) => value.message)
      return
    }
    if (!selector) {
      throw new RuntimeClientError('invalid_argument', 'Missing --bot <name>')
    }
    const bot = await findBot(client, selector)
    const launch = computeBotLaunchUpdate(bot, {
      ...(agent && isBotAgent(agent) ? { agent } : {}),
      model,
      effort,
      clearEffort
    })
    if (effort !== undefined) {
      await validateBotModelEffort(client, {
        agent: launch.targetAgent,
        model: launch.targetModel,
        effort: launch.targetEffort
      })
    }
    const nextFallback = parseFallbackFlag(fallbackRaw, clearFallback, launch.targetAgent)
    if (nextFallback) {
      for (const entry of nextFallback) {
        if (entry.effort !== undefined) {
          await validateBotModelEffort(client, {
            agent: entry.agent,
            model: entry.model,
            effort: entry.effort
          })
        }
      }
    }
    const launchSummary = `agent=${launch.targetAgent}${formatLaunchSpecSuffix(launch.targetModel, launch.targetEffort)}`
    const parts = [
      ...(launch.hasLaunchMutation ? [launchSummary] : []),
      ...(nextFallback === null
        ? ['fallback=(none)']
        : nextFallback !== undefined
          ? [`fallback=${nextFallback.map(formatBotFallbackEntry).join(', ')}`]
          : [])
    ]
    if (!flags.has('yes')) {
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        throw new RuntimeClientError(
          'invalid_argument',
          'Updating bot agent settings requires confirmation. Pass --yes to confirm.'
        )
      }
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      try {
        const answer = await rl.question(`Update ${bot.name} (${parts.join(', ')})? [y/N] `)
        if (!/^y(?:es)?$/i.test(answer.trim())) {
          throw new RuntimeClientError('invalid_argument', 'Cancelled; nothing was changed.')
        }
      } finally {
        rl.close()
      }
    }
    const updated = await callBots<{ bot: Bot }>(client, 'bots.update', {
      botId: bot.id,
      updates: {
        ...(agent ? { agent } : {}),
        ...(launch.hasLaunchMutation ? { launch: launch.launchUpdate } : {}),
        ...(nextFallback !== undefined ? { fallbackAgents: nextFallback } : {})
      }
    })
    const savedBot = updated.result.bot
    const savedFallbacks = normalizeBotFallbackAgents(savedBot.fallbackAgents, savedBot.agent)
    printResult(
      { ...updated, result: savedBot },
      json,
      (value) =>
        `Updated ${value.name}: agent=${value.agent}${formatLaunchSpecSuffix(value.launch?.model, value.launch?.options?.effort)}, fallback=${savedFallbacks.length ? savedFallbacks.map(formatBotFallbackEntry).join(', ') : '(none)'}.`
    )
  }
}
