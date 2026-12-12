import {
  BotGroupCreate,
  BotGroupRead,
  BotGroupTurnRows,
  BotGroupSend,
  BotGroupUpdate,
  BotGroupStop,
  BotGroupDelete,
  BotGroupNewThread,
  BotGroupRenameThread,
  BotGroupReorder
} from '../../../../shared/bots/bot-group'
import { runtimeBotGroups } from '../../../bots/bot-group-runtime'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'
import { isPersonCaller } from './orchestration/access/worker-approval-access'

function canAccessBotGroupConversation(context: RpcContext): boolean {
  return (
    !context.plugin &&
    (isPersonCaller(context) ||
      (isAgentRpcCaller(context.caller) &&
        context.runtime.requireStore().getSettings().botGroupCliAccessEnabled === true))
  )
}

function assertBotGroupAccess(context: RpcContext): void {
  if (canAccessBotGroupConversation(context)) {
    return
  }
  if (isAgentRpcCaller(context.caller) && !context.plugin) {
    throw new InvalidArgumentError(
      'Turn on “Allow CLI access to group chats” for this host in Orca Settings → Bots.'
    )
  }
  throw new InvalidArgumentError(
    'Use the group chat as its human owner. Bots use the explicit question or handoff action.'
  )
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
    handler: (_params, context) => {
      const { runtime } = context
      if (!runtime.bots.enabled()) {
        return { groups: [] }
      }
      const groups = runtimeBotGroups(runtime).store.listing()
      return {
        groups: canAccessBotGroupConversation(context)
          ? groups
          : groups.map(({ latest: _latest, threads, ...group }) => ({
              ...group,
              ...(threads && {
                threads: threads.map(({ title: _title, ...thread }) => thread)
              })
            }))
      }
    }
  }),
  defineMethod({
    name: 'bots.groups.create',
    permission: 'workspace',
    share: 'not-shared',
    params: BotGroupCreate,
    handler: async (params, context) => {
      assertBotGroupAccess(context)
      assertRemoteRosterCaller(context, params.remoteBots)
      return { group: await runtimeBotGroups(context.runtime).create(params) }
    }
  }),
  defineMethod({
    name: 'bots.groups.update',
    permission: 'workspace',
    share: 'not-shared',
    params: BotGroupUpdate,
    handler: async (params, context) => {
      assertBotGroupAccess(context)
      assertRemoteRosterCaller(context, params.remoteBots)
      return { group: await runtimeBotGroups(context.runtime).update(params) }
    }
  }),
  defineMethod({
    name: 'bots.groups.reorder',
    permission: 'workspace',
    share: 'not-shared',
    params: BotGroupReorder,
    handler: (params, context) => {
      assertBotGroupAccess(context)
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
      assertBotGroupAccess(context)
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
      assertBotGroupAccess(context)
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
      assertBotGroupAccess(context)
      return {
        message: await runtimeBotGroups(context.runtime).send(params, {
          local: context.caller?.kind === 'desktop'
        })
      }
    }
  }),
  defineMethod({
    name: 'bots.groups.stop',
    permission: 'workspace',
    share: 'not-shared',
    params: BotGroupStop,
    handler: async (params, context) => {
      assertBotGroupAccess(context)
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
      assertBotGroupAccess(context)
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
      assertBotGroupAccess(context)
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
      assertBotGroupAccess(context)
      await runtimeBotGroups(context.runtime).delete(params.groupId)
      return { deleted: true }
    }
  })
]
