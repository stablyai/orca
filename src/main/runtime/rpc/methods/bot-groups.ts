import {
  BotGroupCreate,
  BotGroupRead,
  BotGroupTurnRows,
  BotGroupSend,
  BotGroupReparent,
  BotGroupCorrect,
  BotGroupUpdate,
  BotGroupStop,
  BotGroupDelete,
  BotGroupNewThread,
  BotGroupRenameThread,
  BotGroupReorder
} from '../../../../shared/bots/bot-group'
import { correctBotGroupMessage } from '../../../bots/bot-group-correction'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import { runtimeBotGroups } from '../../../bots/bot-group-runtime'
import { defineMethod, type RpcContext } from '../core'

/** Rooms are run by their human owner, on the desktop or a paired device. */
export function assertBotGroupOwner(context: Pick<RpcContext, 'caller'>): void {
  if (context.caller?.kind === 'desktop' || context.caller?.kind === 'paired-device') {
    return
  }
  throw new Error(
    'Use the group chat as its human owner. Bots use the explicit question or handoff action.'
  )
}

function isHumanGroupOwner({ caller, callerScope }: Pick<RpcContext, 'caller' | 'callerScope'>) {
  return (
    callerScope?.kind !== 'bot-share' &&
    (caller?.kind === 'desktop' || (caller?.kind === 'paired-device' && !caller.agent))
  )
}

function assertAutoRoutingOwner(context: RpcContext, params: { autoRouting?: unknown }): void {
  if (params.autoRouting !== undefined && !isHumanGroupOwner(context)) {
    throw new Error('Only the room owner can change automatic routing.')
  }
}

/** Bots on other computers join or leave only from this computer's own window. */
function assertRemoteRosterCaller(
  context: Pick<RpcContext, 'caller' | 'runtime'>,
  remoteBots: readonly unknown[] | undefined
): void {
  if (remoteBots !== undefined && context.caller?.kind !== 'desktop') {
    throw new Error(
      `To add or remove bots from other computers, use ${context.runtime.readMachineName()}.`
    )
  }
}

export const BOT_GROUP_METHODS = [
  defineMethod({
    name: 'bots.groups.list',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, { runtime }) => ({
      groups: runtime.bots.enabled() ? runtimeBotGroups(runtime).store.listing() : []
    })
  }),
  defineMethod({
    name: 'bots.groups.create',
    permission: 'workspace',
    share: 'not-shared',
    params: BotGroupCreate,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      assertRemoteRosterCaller(context, params.remoteBots)
      assertAutoRoutingOwner(context, params)
      return { group: await runtimeBotGroups(context.runtime).create(params) }
    }
  }),
  defineMethod({
    name: 'bots.groups.update',
    permission: 'workspace',
    share: 'not-shared',
    params: BotGroupUpdate,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      assertRemoteRosterCaller(context, params.remoteBots)
      assertAutoRoutingOwner(context, params)
      return { group: await runtimeBotGroups(context.runtime).update(params) }
    }
  }),
  defineMethod({
    name: 'bots.groups.reorder',
    permission: 'workspace',
    share: 'not-shared',
    params: BotGroupReorder,
    handler: (params, context) => {
      assertBotGroupOwner(context)
      context.runtime.bots.assertEnabled()
      const groups = runtimeBotGroups(context.runtime)
      groups.store.get(params.groupId)
      groups.store.setSidebarOrder(params.groupId, params.sidebarOrder)
      groups.changed()
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'bots.groups.read',
    permission: 'workspace',
    share: 'not-shared',
    params: BotGroupRead,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      context.runtime.bots.assertEnabled()
      return runtimeBotGroups(context.runtime).read(params)
    }
  }),
  defineMethod({
    name: 'bots.groups.turnRows',
    permission: 'workspace',
    share: 'not-shared',
    params: BotGroupTurnRows,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      context.runtime.bots.assertEnabled()
      return {
        items: await runtimeBotGroups(context.runtime).turnRows(params, context.signal)
      }
    }
  }),
  defineMethod({
    name: 'bots.groups.send',
    permission: 'workspace',
    share: 'not-shared',
    params: BotGroupSend,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      const authenticOwner = isHumanGroupOwner(context)
      return {
        message: await runtimeBotGroups(context.runtime).send(params, {
          local: context.caller?.kind === 'desktop',
          autoRoute: authenticOwner,
          authenticOwner
        })
      }
    }
  }),
  defineMethod({
    name: 'bots.groups.reparent',
    permission: 'workspace',
    share: 'not-shared',
    params: BotGroupReparent,
    handler: async (params, context) => {
      const { runtime } = context
      if (!isHumanGroupOwner(context)) {
        throw new Error('Only the room owner can move group messages.')
      }
      runtime.bots.assertEnabled()
      await runtimeBotGroups(runtime).reparent(params)
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'bots.groups.correct',
    permission: 'workspace',
    share: 'not-shared',
    params: BotGroupCorrect,
    handler: (params, { caller, callerScope, runtime }) => {
      if (!isAgentRpcCaller(caller) || callerScope?.kind === 'bot-share') {
        throw new Error('Room corrections require a verified member serving the owner’s message.')
      }
      runtime.bots.assertEnabled()
      return correctBotGroupMessage(runtimeBotGroups(runtime), params)
    }
  }),
  defineMethod({
    name: 'bots.groups.stop',
    permission: 'workspace',
    share: 'not-shared',
    params: BotGroupStop,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      return {
        results: await runtimeBotGroups(context.runtime).stop(
          params.groupId,
          params.botId,
          params.threadId
        )
      }
    }
  }),
  defineMethod({
    name: 'bots.groups.newThread',
    permission: 'workspace',
    share: 'not-shared',
    params: BotGroupNewThread,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      context.runtime.bots.assertEnabled()
      return runtimeBotGroups(context.runtime).newThread(params.groupId)
    }
  }),
  defineMethod({
    name: 'bots.groups.renameThread',
    permission: 'workspace',
    share: 'not-shared',
    params: BotGroupRenameThread,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      context.runtime.bots.assertEnabled()
      return { group: await runtimeBotGroups(context.runtime).renameThread(params) }
    }
  }),
  defineMethod({
    name: 'bots.groups.delete',
    permission: 'workspace',
    share: 'not-shared',
    params: BotGroupDelete,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      await runtimeBotGroups(context.runtime).delete(params.groupId)
      return { deleted: true }
    }
  })
]
