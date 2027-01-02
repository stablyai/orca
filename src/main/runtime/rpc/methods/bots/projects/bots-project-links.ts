// Linked Folder Projects and portable definitions: list/link/unlink a bot's Folder Projects, and
// back up or restore its role, own skills, selected memories and project links.
import {
  BotDefinitionExport,
  BotDefinitionRestore,
  BotLinkedProjectLink,
  BotLinkedProjects,
  BotLinkedProjectUnlink
} from '#shared/rpc-contract/bots-params'
import {
  exportBotDefinition,
  restoreBotDefinition
} from '../../../../../bots/definition/bot-definition-backup'
import {
  botLinkedProjectViews,
  linkBotFolderProject,
  unlinkBotFolderProject
} from '../../../../../bots/projects/bot-project-links'
import { botShareScopeOf } from '../../../../../bots/team-share/bot-share-chats'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { namedOrCallerBot } from '../access/caller-bot'

const OWNER_REFUSAL = 'Only your owner changes a bot’s linked projects, in Orca.'

function refuseTeammate(context: RpcContext): void {
  if (botShareScopeOf(context)) {
    throw new InvalidArgumentError(OWNER_REFUSAL)
  }
}

function ownerBot(runtime: RpcContext['runtime'], botId: string, context: RpcContext) {
  refuseTeammate(context)
  runtime.parts.bots.records.assertEnabled()
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new InvalidArgumentError('No such bot.')
  }
  return bot
}

export const BOT_PROJECT_LINK_METHODS = [
  defineMethod({
    name: 'bots.linkedProjects',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotLinkedProjects,
    handler: async (params, context) => {
      refuseTeammate(context)
      const { bot } = namedOrCallerBot(params, context)
      return {
        botId: bot.id,
        botName: bot.name,
        projects: botLinkedProjectViews(context.runtime, bot)
      }
    }
  }),
  defineMethod({
    name: 'bots.linkedProject.link',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotLinkedProjectLink,
    handler: async (params, context) => {
      refuseTeammate(context)
      const { bot } = namedOrCallerBot(params, context)
      return linkBotFolderProject(
        context.runtime,
        bot.id,
        params.project,
        params.replace ? { replace: params.replace } : undefined
      )
    }
  }),
  defineMethod({
    name: 'bots.linkedProject.unlink',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotLinkedProjectUnlink,
    handler: async (params, context) => {
      refuseTeammate(context)
      const { bot } = namedOrCallerBot(params, context)
      return unlinkBotFolderProject(context.runtime, bot.id, params.project)
    }
  }),
  defineMethod({
    name: 'bots.definition.export',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotDefinitionExport,
    handler: async (params, context) => {
      ownerBot(context.runtime, params.botId, context)
      return exportBotDefinition(context.runtime, {
        botId: params.botId,
        directory: params.directory,
        ...(params.skills !== undefined ? { skills: params.skills } : {}),
        ...(params.memory !== undefined ? { memory: params.memory } : {})
      })
    }
  }),
  defineMethod({
    name: 'bots.definition.restore',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotDefinitionRestore,
    handler: async (params, context) => {
      refuseTeammate(context)
      return restoreBotDefinition(context.runtime, {
        filePath: params.filePath,
        ...(params.agent !== undefined ? { agent: params.agent } : {})
      })
    }
  })
]
