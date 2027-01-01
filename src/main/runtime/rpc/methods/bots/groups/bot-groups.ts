import {
  BotGroupCreate,
  BotGroupRead,
  BotGroupTurnRows,
  BotGroupSend,
  BotGroupUpdate,
  BotGroupStop,
  BotGroupDelete,
  BotGroupNewThread,
  BotGroupCreateThread,
  BotGroupRenameThread,
  BotGroupReorder
} from '#shared/bots/groups/bot-group-command-schemas'
import { discoverStoredBotGroups } from '../../../../../bots/groups/bot-group-runtime-registry'
import { loadBotSubsystems } from '../../../../construction/bot-subsystems-slot'
import { loadOrchestrationDbClass } from '../../../../orchestration/db/orchestration-db-class'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { rememberClientWrite } from '../../client-writes/client-write-answers'
import { fromOwnersTerminal } from '../access/owner-turn'

async function botGroups(runtime: OrcaRuntimeService) {
  // Room storage may create the orchestration DB synchronously.
  const [bots] = await Promise.all([loadBotSubsystems(), loadOrchestrationDbClass()])
  return bots.runtimeBotGroups(runtime)
}

/** Rooms are run by their human owner, on the desktop or a paired device. */
export function assertBotGroupOwner(context: Pick<RpcContext, 'caller'>): void {
  if (context.caller?.kind === 'desktop' || context.caller?.kind === 'paired-device') {
    return
  }
  throw new Error(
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
      `To add or remove bots from other computers, use ${context.runtime.parts.host.readMachineName()}.`
    )
  }
}

/** Paired callers without a desktop tab bar (phones, relayed phones) open the room tab on the host. */
function opensRoomTabOnHost(
  context: Pick<RpcContext, 'caller'>,
  requested: boolean | undefined
): boolean {
  return requested ?? context.caller?.kind === 'paired-device'
}

export const BOT_GROUP_METHODS = [
  defineMethod({
    name: 'bots.groups.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) => {
      const groups = runtime.parts.bots.records.enabled()
        ? await discoverStoredBotGroups(runtime)
        : null
      return { groups: groups?.store.listing() ?? [] }
    }
  }),
  defineMethod({
    name: 'bots.groups.create',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupCreate,
    handler: ({ clientWriteId, ...params }, context) =>
      rememberClientWrite('bots.groups.create', clientWriteId, context, async () => {
        assertBotGroupOwner(context)
        assertRemoteRosterCaller(context, params.remoteBots)
        const groups = await botGroups(context.runtime)
        return {
          group: await groups.create(params, {
            openTab: opensRoomTabOnHost(context, params.openTab)
          })
        }
      })
  }),
  defineMethod({
    name: 'bots.groups.update',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupUpdate,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      assertRemoteRosterCaller(context, params.remoteBots)
      const groups = await botGroups(context.runtime)
      return { group: await groups.update(params) }
    }
  }),
  defineMethod({
    name: 'bots.groups.reorder',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupReorder,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      context.runtime.parts.bots.records.assertEnabled()
      const groups = await botGroups(context.runtime)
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
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupRead,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      context.runtime.parts.bots.records.assertEnabled()
      const groups = await botGroups(context.runtime)
      return groups.read(params)
    }
  }),
  defineMethod({
    name: 'bots.groups.turnRows',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupTurnRows,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      context.runtime.parts.bots.records.assertEnabled()
      const groups = await botGroups(context.runtime)
      return {
        items: await groups.turnRows(params, context.signal)
      }
    }
  }),
  defineMethod({
    name: 'bots.groups.send',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupSend,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      const groups = await botGroups(context.runtime)
      return {
        message: await groups.send(params, {
          local: context.caller?.kind === 'desktop'
        })
      }
    }
  }),
  defineMethod({
    name: 'bots.groups.stop',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupStop,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      const groups = await botGroups(context.runtime)
      return {
        results: await groups.stop(params.groupId, params.botId, params.threadId)
      }
    }
  }),
  defineMethod({
    name: 'bots.groups.createThread',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotGroupCreateThread,
    handler: async ({ group, groupId: exactGroupId, title, requestId }, context) => {
      const evidence = context.orchestrationCompatibilityEvidence
      if (
        context.callerScope?.kind !== 'owner' ||
        context.caller?.kind !== 'local-cli' ||
        context.caller.unconfirmed ||
        evidence?.agentSessionId ||
        evidence?.host ||
        !(await fromOwnersTerminal(context))
      ) {
        throw new InvalidArgumentError("Run this command from the group owner's local terminal.")
      }
      context.runtime.parts.bots.records.assertEnabled()
      const groups = await botGroups(context.runtime)
      const all = groups.store.list({ strict: true })
      const byId = all.find((item) => item.id === (exactGroupId ?? group))
      if (!byId && exactGroupId !== undefined) {
        throw new InvalidArgumentError(
          `No local bot group has ID ${JSON.stringify(exactGroupId)}. With --request-id, --group requires a group ID. Stop if you cannot confirm the original group ID.`
        )
      }
      const matches = byId ? [byId] : all.filter((item) => item.name === group)
      if (!matches.length) {
        throw new InvalidArgumentError(
          `No local bot group matches ${JSON.stringify(group)}. Check the group name or ID in Orca.`
        )
      }
      if (matches.length > 1) {
        throw new InvalidArgumentError(
          `Several groups are named ${JSON.stringify(group)}. Use --group with one of these IDs instead. ${matches.map((item) => item.id).join(', ')}`
        )
      }
      const groupId = matches[0].id
      const { threadId } = await groups.newThread(groupId, { named: { title, requestId } })
      return { groupId, threadId, title }
    }
  }),
  defineMethod({
    name: 'bots.groups.newThread',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupNewThread,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      context.runtime.parts.bots.records.assertEnabled()
      const groups = await botGroups(context.runtime)
      return groups.newThread(params.groupId, {
        openTab: opensRoomTabOnHost(context, params.openTab)
      })
    }
  }),
  defineMethod({
    name: 'bots.groups.renameThread',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupRenameThread,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      context.runtime.parts.bots.records.assertEnabled()
      const groups = await botGroups(context.runtime)
      return { group: await groups.renameThread(params) }
    }
  }),
  defineMethod({
    name: 'bots.groups.delete',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupDelete,
    handler: async (params, context) => {
      assertBotGroupOwner(context)
      const groups = await botGroups(context.runtime)
      await groups.delete(params.groupId)
      return { deleted: true }
    }
  })
]
