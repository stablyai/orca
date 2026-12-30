import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { AgentListRow } from '../../agents/agent-list-rows'
import type { ActivityBotRow } from '../../activity/activity-entries'
import type { HomeBotRow } from './home-bot-row-views'
import type { HomeComputerEntry } from './home-computer-record'

export type BotForAgent = (row: AgentListRow) => ActivityBotRow | undefined

// A chat can arrive through a different relay from the route Home chose for the same installation.
export function indexHomeBots(
  rows: readonly HomeBotRow[],
  routes: readonly HomeComputerEntry[] = []
): BotForAgent {
  const installations = new Map(routes.map((route) => [route.key, route.installationId]))
  const byBot = new Map<string, ActivityBotRow>()
  const key = (route: string, id: string) => JSON.stringify([installations.get(route) ?? route, id])
  for (const row of rows) {
    if (row.kind === 'bot') {
      byBot.set(key(row.computerKey, row.bot.id), row)
    }
  }
  return ({ hostId, entry }) => {
    const route = `${hostId}\n${entry.executionHost?.id ?? LOCAL_EXECUTION_HOST_ID}`
    return entry.bot ? byBot.get(key(route, entry.bot.id)) : undefined
  }
}
