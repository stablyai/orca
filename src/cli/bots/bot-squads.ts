import type { BotSquad } from '../../shared/bots/bot-squads'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot, type BotsListResult } from './bot'

function formatSquad(squad: BotSquad, botNamesById: ReadonlyMap<string, string>): string {
  const resolved: string[] = []
  let unresolvedCount = 0
  for (const key of squad.memberKeys) {
    const bareId = key.includes('/') ? key.slice(key.indexOf('/') + 1) : key
    const name = botNamesById.get(bareId)
    if (name) {
      resolved.push(name)
    } else {
      unresolvedCount += 1
    }
  }
  const count = resolved.length
  const extra = unresolvedCount > 0 ? `, +${unresolvedCount} unavailable` : ''
  const head = `${squad.name} (${count} ${count === 1 ? 'bot' : 'bots'}${extra})  id: ${squad.id}`
  return count > 0 ? `${head}\n  Members: ${resolved.join(', ')}` : head
}

export const BOT_SQUAD_HANDLERS: Record<string, CommandHandler> = {
  'bot squad list': async ({ client, json }) => {
    const [squadsRes, botsRes] = await Promise.all([
      callBots<{ squads: BotSquad[] }>(client, 'bots.squads.list'),
      callBots<BotsListResult>(client, 'bots.list')
    ])
    const botNames = new Map(botsRes.result.bots.map((bot) => [bot.id, bot.name]))
    printResult(squadsRes, json, (value) =>
      value.squads.length === 0
        ? 'No squads.'
        : value.squads.map((squad) => formatSquad(squad, botNames)).join('\n\n')
    )
  },
  'bot squad create': async ({ flags, client, json }) => {
    const name = getRequiredStringFlag(flags, 'name')
    const botSelectors = getRepeatedStringFlag(flags, 'bot')
    const memberKeys = await Promise.all(
      botSelectors.map(async (selector) => (await findBot(client, selector)).id)
    )
    const result = await callBots<{ squad: BotSquad; squads: BotSquad[] }>(
      client,
      'bots.squads.create',
      { name, ...(memberKeys.length > 0 ? { memberKeys } : {}) }
    )
    printResult(result, json, ({ squad }) => `Created squad "${squad.name}" (${squad.id}).`)
  },
  'bot squad rename': async ({ flags, client, json }) => {
    const squad = getRequiredStringFlag(flags, 'squad')
    const name = getRequiredStringFlag(flags, 'name')
    const result = await callBots<{ squad: BotSquad; squads: BotSquad[] }>(
      client,
      'bots.squads.rename',
      { squad, name }
    )
    printResult(result, json, ({ squad: saved }) => `Renamed squad to "${saved.name}".`)
  },
  'bot squad delete': async ({ flags, client, json }) => {
    const squad = getRequiredStringFlag(flags, 'squad')
    const result = await callBots<{ deleted: string; squads: BotSquad[] }>(
      client,
      'bots.squads.delete',
      { squad }
    )
    printResult(
      result,
      json,
      () => 'Deleted squad. Its member bots stay at the top level of your Bots list.'
    )
  },
  'bot squad assign': async ({ flags, client, json }) => {
    const botSelector = getRequiredStringFlag(flags, 'bot')
    const none = flags.get('none') === true
    const squad = getOptionalStringFlag(flags, 'squad')
    if (none && squad) {
      throw new RuntimeClientError('invalid_argument', 'Pass either --squad or --none, not both.')
    }
    if (!none && !squad) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --squad <name|id> or --none to move the bot back to top level.'
      )
    }
    const bot = await findBot(client, botSelector)
    const result = await callBots<{ squad: BotSquad | null; squads: BotSquad[] }>(
      client,
      'bots.squads.assign',
      {
        botKey: bot.id,
        squad: none ? null : squad!
      }
    )
    printResult(result, json, ({ squad: resolvedSquad }) =>
      none
        ? `Moved "${bot.name}" to top level.`
        : `Assigned "${bot.name}" to squad "${resolvedSquad?.name ?? squad}".`
    )
  }
}
