import { createInterface } from 'node:readline/promises'
import { BOT_AGENTS, isBotAgent, type Bot } from '../../shared/bot-types'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { BotRosterEntry } from '../../shared/bot-roster'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import { callBots, findBot, type BotsListResult } from './bot'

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
    const payload = {
      bot: target.name,
      botId: target.id,
      agent: target.agent,
      ...(target.launch?.model ? { model: target.launch.model } : {}),
      fallbackAgents: target.fallbackAgents ?? []
    }
    printResult({ ...listResponse, result: payload }, json, (value) =>
      [
        `${value.bot}  agent: ${value.agent}`,
        `  model: ${value.model ?? '(default)'}`,
        `  fallback: ${value.fallbackAgents.length ? value.fallbackAgents.join(', ') : '(none)'}`
      ].join('\n')
    )
  },
  'bot agent set': async ({ flags, client, json }) => {
    const agent = getRequiredStringFlag(flags, 'agent')
    if (!isBotAgent(agent)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--agent is one of: ${BOT_AGENTS.join(', ')}`
      )
    }
    const model = getOptionalStringFlag(flags, 'model')
    const selector = getOptionalStringFlag(flags, 'bot')
    const callerSessionId = readInjectedAgentSessionId()
    if (callerSessionId) {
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
    if (!flags.has('yes')) {
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        throw new RuntimeClientError(
          'invalid_argument',
          'Changing a bot’s default agent requires confirmation. Pass --yes to confirm.'
        )
      }
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      try {
        const answer = await rl.question(
          `Change ${bot.name}'s default agent for new chats from ${bot.agent} to ${agent}${model ? ` (${model})` : ''}? [y/N] `
        )
        if (!/^y(?:es)?$/i.test(answer.trim())) {
          throw new RuntimeClientError('invalid_argument', 'Cancelled; nothing was changed.')
        }
      } finally {
        rl.close()
      }
    }
    const updated = await callBots<Bot>(client, 'bots.update', {
      botId: bot.id,
      updates: { agent, launch: model ? { model } : null }
    })
    printResult(
      updated,
      json,
      (value) =>
        `Updated ${value.name}'s default agent for new chats to ${value.agent}${value.launch?.model ? ` (${value.launch.model})` : ''}.`
    )
  }
}
