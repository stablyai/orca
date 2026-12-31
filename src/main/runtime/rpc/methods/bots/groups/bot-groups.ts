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
} from '../../../../../../shared/bots/groups/bot-group'
import { BotGroupOfferGeneration } from '#shared/bots/groups/bot-group-command-schemas'
import { discoverStoredBotGroups } from '../../../../../bots/groups/bot-group-runtime-registry'
import { loadBotSubsystems } from '../../../../construction/bot-subsystems-slot'
import { loadOrchestrationDbClass } from '../../../../orchestration/db/orchestration-db-class'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { rememberClientWrite } from '../../client-writes/client-write-answers'
import { BOT_GROUP_CREATE_OFFER_METHOD } from './bot-group-create-offer'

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

/** Accepting a bot's offer card is strictly a local desktop owner action (never CLI, paired device, phone or plugin). */
function assertBotGroupOfferAcceptor(
  context: Pick<RpcContext, 'caller' | 'plugin'>,
  remoteBots: readonly unknown[] | undefined
): void {
  if (context.caller?.kind !== 'desktop' || context.plugin !== undefined) {
    throw new InvalidArgumentError('Create a group from its offer card in Orca on this computer.')
  }
  if (remoteBots !== undefined) {
    throw new InvalidArgumentError('Offered groups support local bots on this computer only.')
  }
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
      const enabled = runtime.parts.bots.records.enabled()
      const groups = enabled ? await discoverStoredBotGroups(runtime) : null
      const db = enabled
        ? runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()
        : null
      // Read reopened offer generations even when the last group on this host was deleted.
      const generationPage =
        groups?.store.offerGenerations() ??
        (db && !db.isClosed ? db.botGroups.offers.listBotGroupOfferGenerations() : undefined)
      const hasGenerations = generationPage && Object.keys(generationPage.generations).length > 0
      return {
        groups: groups?.store.listing() ?? [],
        ...(hasGenerations ? { offerGenerations: generationPage.generations } : {}),
        ...(generationPage?.truncated ? { offerGenerationsTruncated: true as const } : {})
      }
    }
  }),
  defineMethod({
    name: 'bots.groups.offerGeneration',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupOfferGeneration,
    handler: ({ offerId }, { runtime }) => {
      if (!runtime.parts.bots.records.enabled()) {
        return { generation: 1 }
      }
      const db = runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()
      const generation =
        db && !db.isClosed ? db.botGroups.offers.getBotGroupOfferGeneration(offerId) : null
      return { generation: generation ?? 1 }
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
        if (params.fromOffer) {
          assertBotGroupOfferAcceptor(context, params.remoteBots)
        } else {
          assertRemoteRosterCaller(context, params.remoteBots)
        }
        const groups = await botGroups(context.runtime)
        return {
          group: await groups.create(params, {
            openTab: opensRoomTabOnHost(context, params.openTab)
          })
        }
      })
  }),
  BOT_GROUP_CREATE_OFFER_METHOD,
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
