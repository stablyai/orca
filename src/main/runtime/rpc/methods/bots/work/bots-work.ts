// A bot's work record over RPC: `orca bot work list`, and `forget` when its owner starts fresh.
import type { BotWorkerSummary, BotWorkListResult } from '#shared/bots/work/bot-work-list'
import type { Bot } from '#shared/bot-types'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { BotWorkForget, BotWorkList } from '#shared/rpc-contract/bots-work-params'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import {
  ensurePersistedStructuredAgentSessionHostUnlessRefused,
  hasOpenOrSavedChats
} from '../../../../agent-session/installation/structured-agent-session-host-refusal'
import {
  createLineageRunningSessionResolver,
  readAgentSessionRecordStore
} from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import { sessionTabPlaceCheck } from '../../../../orchestration/mailbox/routing/structured-session-mail-address'
import {
  structuredWorkerIdentityFromRow,
  type StructuredWorkerIdentity
} from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'

/** A session id names a chat only on its own host, so a paired client's claim names none. */
function callerOf(callerSessionId: string | undefined, context: RpcContext): string | undefined {
  return context.pairedDeviceId === undefined ? callerSessionId : undefined
}

/** The named bot, else the one whose chat runs the command. A bot acts only on its own work; --bot
 *  is for its owner's own terminal. */
function botOf(params: { botId?: string; callerSessionId?: string }, context: RpcContext): Bot {
  const { runtime } = context
  const caller = callerOf(params.callerSessionId, context)
  const callerBot = caller ? botOfSession(runtime.parts.bots.records, caller) : null
  if (callerBot && params.botId && params.botId !== callerBot.id) {
    throw new InvalidArgumentError('A bot can reach only its own work.')
  }
  const bot = params.botId
    ? runtime.parts.bots.records.list().find((entry) => entry.id === params.botId)
    : callerBot
  if (!bot) {
    throw new InvalidArgumentError('Name the bot with --bot, or run this from the bot’s chat.')
  }
  return bot
}

/** Live open-tab state for local structured chat workers in the bot's folder; batched off the runtime thread so cached work reads never go stale. */
async function withWorkerOpenTabs(
  runtime: RpcContext['runtime'],
  bot: Pick<Bot, 'folderWorkspaceId'>,
  items: BotWorkerSummary[]
): Promise<BotWorkerSummary[]> {
  const db = runtime.parts.orchestration.getExistingOrchestrationDb()
  const localDispatchIds = items
    .filter((item) => item.server === null)
    .map((item) => item.dispatchId)
  if (!db || localDispatchIds.length === 0) {
    return items
  }
  const { lineages } = await orchestrationReader().read(db, 'workerLineageRows', {
    dispatchIds: localDispatchIds
  })
  const structuredByDispatch = new Map<string, StructuredWorkerIdentity>()
  for (const dispatchId of localDispatchIds) {
    const resource = lineages.get(dispatchId)?.resource
    const worker = resource ? structuredWorkerIdentityFromRow(resource) : null
    if (worker) {
      structuredByDispatch.set(dispatchId, worker)
    }
  }
  if (structuredByDispatch.size === 0) {
    return items
  }
  let store = readAgentSessionRecordStore()
  if (!store && (await hasOpenOrSavedChats())) {
    await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
      runtime.parts.chatHost.ensureStructuredAgentSessionHost()
    ).catch(() => undefined)
    store = readAgentSessionRecordStore()
  }
  if (!store) {
    return items
  }
  const resolveRunning = createLineageRunningSessionResolver(store)
  const place = sessionTabPlaceCheck(store)
  return items.map((item) => {
    const worker = item.server === null ? structuredByDispatch.get(item.dispatchId) : undefined
    if (!worker) {
      return item
    }
    const running = resolveRunning(worker.sessionId)
    if (
      running.kind !== 'here' ||
      !botOfHomeWorkspace([bot], running.record.location.workspaceId)
    ) {
      return item
    }
    return {
      ...item,
      openTab: place(running.sessionId) === 'tab' && running.record.sleptAt === undefined
    }
  })
}

export const BOT_WORK_METHODS = [
  defineMethod({
    name: 'bots.work.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotWorkList,
    handler: async (params, context): Promise<BotWorkListResult> => {
      context.runtime.parts.bots.records.assertEnabled()
      const bot = botOf(params, context)
      const items = await withWorkerOpenTabs(
        context.runtime,
        bot,
        await context.runtime.parts.bots.botWork.list(bot.id)
      )
      return { items, botName: bot.name }
    }
  }),
  defineMethod({
    name: 'bots.work.forget',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotWorkForget,
    handler: async (params, context) => {
      context.runtime.parts.bots.records.assertEnabled()
      const caller = callerOf(params.callerSessionId, context)
      const botId = caller
        ? botOfSession(context.runtime.parts.bots.records, caller)?.id
        : undefined
      return {
        forgotten: caller ? await context.runtime.parts.bots.botWork.forget(caller, botId) : false
      }
    }
  })
]
