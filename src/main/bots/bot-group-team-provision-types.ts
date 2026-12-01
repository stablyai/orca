import type { Bot } from '../../shared/bot-types'
import type { BotGroup } from '../../shared/bots/bot-group'
import type { BotGroupTemplateMember } from '../../shared/bots/bot-group-templates'
import type { BotGroupTeam } from '../../shared/bots/bot-group-team-schema'
import type { BotGroupTeamStore } from './bot-group-team-store'

export type BotGroupTeamCreateBotInput = {
  teamName: string
  teamLine: string
  member: BotGroupTemplateMember
  name: string
}

export type BotGroupTeamProvisionDeps = {
  store: BotGroupTeamStore
  serializeTeam: <T>(teamId: string, operation: () => Promise<T>) => Promise<T>
  createBot: (input: BotGroupTeamCreateBotInput) => Promise<Pick<Bot, 'id' | 'name'>>
  createGroup: (input: { name: string; botIds: string[] }) => Promise<Pick<BotGroup, 'id'>>
  updateGroup: (input: { groupId: string; botIds: string[] }) => Promise<unknown>
  readGroup: (groupId: string) => BotGroup | null
  groupMemberIds: (groupId: string) => readonly string[] | null
  groupThreadIds: (groupId: string) => readonly string[] | null
  createRoom: (groupId: string) => Promise<{ threadId: string }>
  renameRoom: (input: { groupId: string; threadId: string; title: string }) => Promise<unknown>
  deleteGroup: (groupId: string) => Promise<void>
  notify: () => void
  now: () => number
  newId: () => string
}

export type BotGroupTeamCreateResult = {
  team: BotGroupTeam
  group: BotGroup | null
}
