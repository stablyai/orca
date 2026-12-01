import { randomUUID } from 'node:crypto'
import { mascotAvatar } from '../../../../shared/bot-avatar'
import { botFirstKickoff } from '../../../../shared/bots/bot-import'
import { botTemplate } from '../../../../shared/bots/bot-templates'
import { freeBotName } from '../../../../shared/bots/bot-template-view'
import {
  BotGroupTeamCreate,
  BotGroupTeamDelete,
  BotGroupTeamRetry
} from '../../../../shared/bots/bot-group-team-schema'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import { createBotFromTemplate } from '../../../bots/bot-template-create'
import { runtimeBotChats } from '../../../bots/bot-chat-session'
import { createBotGroupTeam, retryBotGroupTeam } from '../../../bots/bot-group-team-provision'
import { deleteBotGroupTeam } from '../../../bots/bot-group-team-delete'
import type { BotGroupTeamProvisionDeps } from '../../../bots/bot-group-team-provision-types'
import { runtimeBotGroupTeams } from '../../../bots/bot-group-team-runtime'
import { botShareCreateDeps } from './bots-share-create-deps'
import { assertBotGroupOwner } from './bot-groups'
import { defineMethod } from '../core'

function teamDeps(runtime: Parameters<typeof runtimeBotGroupTeams>[0]): BotGroupTeamProvisionDeps {
  const teams = runtimeBotGroupTeams(runtime)
  const groups = teams.groups
  const readGroup = (groupId: string): BotGroup | null =>
    groups.store.list().find((group) => group.id === groupId) ?? null
  return {
    store: teams.store,
    serializeTeam: (teamId, operation) =>
      runKeyedSerializedOperation(teams.queues, `team:${teamId}`, operation),
    createBot: async ({ teamName, teamLine, member, name }) => {
      const template = botTemplate(member.botTemplateId)
      if (!template) {
        throw new Error('This bot template is not available. Update Orca and try again.')
      }
      const bot = await createBotFromTemplate(botShareCreateDeps(runtime), {
        name: freeBotName(
          name,
          runtime.bots.list().map((entry) => entry.name)
        ),
        avatar: mascotAvatar(template.mascot),
        seed: {
          purpose: `${member.role} Part of ${teamName}: ${teamLine}`,
          watches: template.watches,
          does: template.does,
          reports: template.reports,
          templateId: template.id
        },
        fromTemplate: {
          id: template.id,
          skills: [...(member.skills ?? template.skills)]
        }
      })
      runtimeBotChats(runtime)
        .sendToChat(bot.id, botFirstKickoff(bot), 'bot-created')
        .catch((error: unknown) => console.warn('[bots] team member kickoff failed:', error))
      return bot
    },
    createGroup: async ({ name, botIds }) => groups.create({ name, botIds }),
    updateGroup: async ({ groupId, botIds }) => {
      const group = groups.store.get(groupId)
      return groups.update({ groupId, revision: group.revision, botIds })
    },
    readGroup,
    groupMemberIds: (groupId) => readGroup(groupId)?.members.map((member) => member.botId) ?? null,
    groupThreadIds: (groupId) => readGroup(groupId)?.threads?.map((thread) => thread.id) ?? null,
    createRoom: async (groupId) => {
      const { threadId } = await groups.newThread(groupId)
      return { threadId }
    },
    renameRoom: (input) => groups.renameThread(input),
    deleteGroup: (groupId) => groups.delete(groupId),
    notify: () => runtime.notifyBotGroupsChanged(),
    now: Date.now,
    newId: randomUUID
  }
}

export const BOT_TEAM_METHODS = [
  defineMethod({
    name: 'bots.teams.list',
    permission: 'workspace',
    params: null,
    handler: (_params, context) => {
      assertBotGroupOwner(context)
      return {
        teams: context.runtime.bots.enabled()
          ? runtimeBotGroupTeams(context.runtime).store.list()
          : []
      }
    }
  }),
  defineMethod({
    name: 'bots.teams.create',
    permission: 'workspace',
    params: BotGroupTeamCreate,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      context.runtime.bots.assertEnabled()
      return createBotGroupTeam(teamDeps(context.runtime), params)
    }
  }),
  defineMethod({
    name: 'bots.teams.retry',
    permission: 'workspace',
    params: BotGroupTeamRetry,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      context.runtime.bots.assertEnabled()
      return retryBotGroupTeam(teamDeps(context.runtime), params.teamId)
    }
  }),
  defineMethod({
    name: 'bots.teams.delete',
    permission: 'workspace',
    params: BotGroupTeamDelete,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      context.runtime.bots.assertEnabled()
      await deleteBotGroupTeam(teamDeps(context.runtime), params.teamId)
      return { deleted: true }
    }
  })
]
