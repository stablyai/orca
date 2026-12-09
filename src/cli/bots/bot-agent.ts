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
    const bot = getOptionalStringFlag(flags, 'bot')
    const result = await callBots<{
      bot: string
      chatId: string
      sessionId: string
      agent: string
      model?: string
    }>(client, 'bots.chat.setAgent', {
      ...callerChat(),
      ...(bot ? { bot } : {}),
      chatId,
      agent,
      ...(model !== undefined ? { model } : {})
    })
    printResult(
      result,
      json,
      (value) =>
        `Switched chat ${value.chatId} on ${value.bot} to ${value.agent}${value.model ? ` (${value.model})` : ''}.`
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
    const payload = {
      bot: target.name,
      botId: target.id,
      agent: target.agent,
      ...(target.launch?.model ? { model: target.launch.model } : {}),
      fallbackAgents
    }
    printResult({ ...listResponse, result: payload }, json, (value) =>
      [
        `${value.bot}  agent: ${value.agent}`,
        `  model: ${value.model ?? '(default)'}`,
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
    if (model !== undefined && agent === undefined) {
      throw new RuntimeClientError('invalid_argument', '--model requires --agent.')
    }
    const fallbackRaw = getOptionalStringFlag(flags, 'fallback')
    const clearFallback = flags.has('clear-fallback')
    if (agent === undefined && fallbackRaw === undefined && !clearFallback) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --agent <agent> and/or --fallback <agent[:model],...> (or --clear-fallback).'
      )
    }
    const selector = getOptionalStringFlag(flags, 'bot')
    const callerSessionId = readInjectedAgentSessionId()
    if (callerSessionId) {
      if (!agent || fallbackRaw !== undefined || clearFallback) {
        throw new RuntimeClientError(
          'invalid_argument',
          "Updating fallback agents must be run from an owner shell, not from a bot's chat."
        )
      }
      const result = await callBots<{ offered: boolean; message: string }>(
        client,
        'bots.agent.setOffer',
        {
          callerSessionId,
          ...(selector ? { bot: selector } : {}),
          agent,
          ...(model !== undefined ? { model } : {})
        }
      )
      printResult(result, json, (value) => value.message)
      return
    }
    if (!selector) {
      throw new RuntimeClientError('invalid_argument', 'Missing --bot <name>')
    }
    const bot = await findBot(client, selector)
    const targetAgent: BotAgent = agent && isBotAgent(agent) ? agent : bot.agent
    const nextFallback = parseFallbackFlag(fallbackRaw, clearFallback, targetAgent)
    const parts = [
      ...(agent ? [`agent=${agent}${model ? ` (${model})` : ''}`] : []),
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
    const updated = await callBots<Bot>(client, 'bots.update', {
      botId: bot.id,
      updates: {
        ...(agent ? { agent, launch: model ? { model } : null } : {}),
        ...(nextFallback !== undefined ? { fallbackAgents: nextFallback } : {})
      }
    })
    const savedFallbacks = normalizeBotFallbackAgents(
      updated.result.fallbackAgents,
      updated.result.agent
    )
    printResult(
      updated,
      json,
      (value) =>
        `Updated ${value.name}: agent=${value.agent}${value.launch?.model ? ` (${value.launch.model})` : ''}, fallback=${savedFallbacks.length ? savedFallbacks.map(formatBotFallbackEntry).join(', ') : '(none)'}.`
    )
  }
}
