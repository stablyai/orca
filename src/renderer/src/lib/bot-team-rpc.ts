import type { BotGroup } from '../../../shared/bots/bot-group'
import type {
  BotGroupTeam,
  BotGroupTeamCreateParams
} from '../../../shared/bots/bot-group-team-schema'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ownBotHost } from './bot-hosts'

export type BotGroupTeamResult = {
  team: BotGroupTeam
  group: BotGroup | null
}

export function createBotGroupTeam(params: BotGroupTeamCreateParams): Promise<BotGroupTeamResult> {
  return callRuntimeRpc<BotGroupTeamResult>(ownBotHost().target, 'bots.teams.create', params)
}

export async function listBotGroupTeams(): Promise<BotGroupTeam[]> {
  const { teams } = await callRuntimeRpc<{ teams: BotGroupTeam[] }>(
    ownBotHost().target,
    'bots.teams.list'
  )
  return teams
}

export function retryBotGroupTeam(teamId: string): Promise<BotGroupTeamResult> {
  return callRuntimeRpc<BotGroupTeamResult>(ownBotHost().target, 'bots.teams.retry', { teamId })
}

export async function deleteBotGroupTeam(teamId: string): Promise<void> {
  await callRuntimeRpc(ownBotHost().target, 'bots.teams.delete', { teamId })
}
