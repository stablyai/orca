import {
  BotGroupWorkspaceRead,
  BotGroupWorkspaceRecheckStop,
  BotGroupWorkspaceRedeliverReceipt,
  BotGroupWorkspaceResume,
  BotGroupWorkspaceSave,
  BotGroupWorkspaceStatus,
  BotGroupWorkspaceVerifyReceipt
} from '../../../../shared/bots/bot-group'
import type { BotGroupRuntime } from '../../../bots/bot-group-runtime'
import { defineMethod, type RpcContext } from '../core'

export function createBotGroupWorkspaceMethods(
  desktopGroups: (context: RpcContext) => Promise<BotGroupRuntime>
) {
  return [
    defineMethod({
      name: 'bots.groups.workspace.read',
      permission: 'workspace',
      share: 'not-shared',
      params: BotGroupWorkspaceRead,
      handler: async (params, context) => {
        const groups = await desktopGroups(context)
        return (await import('../../../bots/bot-group-workspace-host')).workspaceChoices(
          groups,
          params.groupId
        )
      }
    }),
    defineMethod({
      name: 'bots.groups.workspace.resume',
      permission: 'workspace',
      share: 'not-shared',
      params: BotGroupWorkspaceResume,
      handler: async (params, context) => {
        const groups = await desktopGroups(context)
        return (await import('../../../bots/bot-workspace-resume')).resumeWorkspace(groups, params)
      }
    }),
    defineMethod({
      name: 'bots.groups.workspace.save',
      permission: 'workspace',
      share: 'not-shared',
      params: BotGroupWorkspaceSave,
      handler: async (params, context) => {
        const groups = await desktopGroups(context)
        return (await import('../../../bots/bot-group-workspace-host')).saveGroupWorkspace(
          groups,
          params
        )
      }
    }),
    defineMethod({
      name: 'bots.groups.workspace.status',
      permission: 'workspace',
      share: 'not-shared',
      params: BotGroupWorkspaceStatus,
      handler: async (params, context) => {
        const groups = await desktopGroups(context)
        return (
          await import('../../../bots/workspace-seat-restriction')
        ).inspectWorkspaceStopStatus(groups, params.groupId, params.threadId, params.operationId)
      }
    }),
    defineMethod({
      name: 'bots.groups.workspace.recheckStop',
      permission: 'workspace',
      share: 'not-shared',
      params: BotGroupWorkspaceRecheckStop,
      handler: async (params, context) => {
        const groups = await desktopGroups(context)
        return (await import('../../../bots/workspace-seat-restriction')).recheckSeatRestriction(
          groups,
          params.groupId,
          params.ticket
        )
      }
    }),
    defineMethod({
      name: 'bots.groups.workspace.verifyReceipt',
      permission: 'workspace',
      share: 'not-shared',
      params: BotGroupWorkspaceVerifyReceipt,
      handler: async (params, context) => {
        const groups = await desktopGroups(context)
        return (await import('../../../bots/workspace-seat-restriction')).reconcileWorkspaceReceipt(
          groups,
          params.groupId,
          params.operationId
        )
      }
    }),
    defineMethod({
      name: 'bots.groups.workspace.redeliverReceipt',
      permission: 'workspace',
      share: 'not-shared',
      params: BotGroupWorkspaceRedeliverReceipt,
      handler: async (params, context) => {
        const groups = await desktopGroups(context)
        return (await import('../../../bots/workspace-seat-restriction')).redeliverWorkspaceReceipt(
          groups,
          params.groupId,
          params.operationId
        )
      }
    })
  ]
}
