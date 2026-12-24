// `worker-transfer`: one chat of a bot hands a worker's coordination to another chat of the same bot,
// with the Items that track it, so each has one owner.
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import { isOpenBotItemStatus } from '../../../../../../shared/bots/bot-items'
import type { Bot } from '../../../../../../shared/bot-types'
import { WorkerTransferParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-control-params'
import { dispatchItemUid } from '../../../../../bots/bot-item-dispatch-facts'
import { botHomeOfChat } from '../../../../../bots/bot-conversation-acts-for'
import { isBotOwnChat } from '../../../../../bots/bot-own-chat'
import { botOfSession } from '../../../../../bots/bot-session-tabs'
import type { BotItemRecord } from '../../../../../bots/bot-items-schema'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  planWorkerTransfer,
  transferWorker,
  type WorkerTransferResult
} from '../../../../orchestration/db/runs/worker-transfer'
import { workerRunBindingRefusal } from '../../../../orchestration/db/runs/worker-run-binding'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { botChatTakingMail } from '../../bots-chats'
import { notShared } from '../../../core'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { resolveOrchestrationCaller } from '../runs/run-scope'

function refuse(code: string, message: string): never {
  throw new OrchestrationError(code, `${message} Nothing changed.`, { effectsApplied: false })
}

function chatOfSameBot(runtime: OrcaRuntimeService, bot: Bot, sessionId: string): boolean {
  const store = readAgentSessionRecordStore()
  const record = store?.getRecord(sessionId)
  return Boolean(
    store &&
    record &&
    botOfSession(runtime.bots, sessionId)?.id === bot.id &&
    isBotOwnChat(record, runtime.getOrchestrationDb(), store)
  )
}

/** The bot, and the destination chat that takes its mail; refuses anything but two chats of one bot. */
async function admitChats(
  runtime: OrcaRuntimeService,
  chats: { caller: OrcaSessionId; source: OrcaSessionId; toChat: string }
): Promise<{ bot: Bot; destination: OrcaSessionId }> {
  await runtime.ensureStructuredAgentSessionHost()
  const bot = botOfSession(runtime.bots, chats.source)
  if (!bot || !chatOfSameBot(runtime, bot, chats.source)) {
    refuse('transfer_unsupported', 'The worker is not coordinated by one of a bot’s chats.')
  }
  if (!chatOfSameBot(runtime, bot, chats.caller)) {
    refuse('transfer_forbidden', `Only a chat of ${bot.name} can transfer this worker.`)
  }
  const id = chats.toChat.replace(/^(chat|orca_session_id):/, '')
  const reached = await botChatTakingMail(runtime, bot, id)
  if (!reached || !isOrcaSessionId(reached.sessionId)) {
    refuse('transfer_destination_unavailable', `${bot.name} has no open chat ${chats.toChat}.`)
  }
  const destination = canonicalOrcaSessionId(reached.sessionId)
  if (!chatOfSameBot(runtime, bot, destination)) {
    refuse('transfer_destination_unavailable', `${bot.name} has no open chat ${chats.toChat}.`)
  }
  if (botHomeOfChat(runtime, bot, chats.source) !== botHomeOfChat(runtime, bot, destination)) {
    refuse('transfer_forbidden', 'Those chats work for different people.')
  }
  return { bot, destination }
}

/** Open Items of this bot that track the moving Dispatches, and the other Dispatches they track. */
async function linkedItems(runtime: OrcaRuntimeService, bot: Bot, dispatchIds: readonly string[]) {
  const db = runtime.getOrchestrationDb()
  const store = await runtime.botItems.existingStore()
  const items: BotItemRecord[] = []
  const linked: string[] = []
  if (!store) {
    return { store, items, dispatchIds: linked }
  }
  const uids = new Set([
    ...dispatchIds.flatMap((id) => dispatchItemUid(db, id) ?? []),
    ...(await store.itemsLinking('dispatch', dispatchIds))
  ])
  for (const uid of uids) {
    const item = await store.get(uid)
    if (item && item.ownerBotId === bot.id && isOpenBotItemStatus(item.status)) {
      items.push(item)
      for (const link of await store.links(uid)) {
        if (link.kind === 'dispatch') {
          linked.push(link.ref)
        }
      }
    }
  }
  return { store, items, dispatchIds: linked }
}

/** Moves the Items' owning chat first, so a failed worker move can put them back. */
export async function moveWithItems(
  runtime: OrcaRuntimeService,
  bot: Bot,
  to: OrcaSessionId,
  linked: Awaited<ReturnType<typeof linkedItems>>,
  move: () => WorkerTransferResult
): Promise<WorkerTransferResult & { itemNumbers: number[] }> {
  const { store } = linked
  const chatId = runtime.botItems.chatRootOf(to)
  const moved: BotItemRecord[] = []
  const reassign = async (
    item: BotItemRecord,
    into: string,
    source = runtime.botItems.chatSource(bot, into, runtime.botItems.chatRootOf, null)
  ): Promise<void> => {
    await store?.reassign(
      item.uid,
      {
        kind: 'bot',
        botId: bot.id,
        name: bot.name,
        chatId: into,
        source
      },
      { kind: 'bot', botId: bot.id, chatId: into },
      { fromBotName: bot.name }
    )
  }
  try {
    for (const item of linked.items) {
      // An Item the owner took stays theirs.
      if (item.chatId !== chatId && !item.assigneeKind) {
        await reassign(item, chatId)
        moved.push(item)
      }
    }
    return { ...move(), itemNumbers: linked.items.map((item) => item.number) }
  } catch (error) {
    for (const item of moved.splice(0)) {
      await reassign(item, item.chatId, item.source)
    }
    throw error
  } finally {
    runtime.botItems.changed(moved)
  }
}

function announce(
  runtime: OrcaRuntimeService,
  result: WorkerTransferResult & { itemNumbers: number[] },
  caller: OrcaSessionId,
  destination: OrcaSessionId
): void {
  const db = runtime.getOrchestrationDb()
  const sourceMailbox = `run:${result.sourceRunId}`
  const mailbox = `run:${result.runId}`
  // Waiting checks and queued cards of the old coordinator are the new one's now.
  runtime.cancelMessageWaiters(sourceMailbox)
  runtime.cancelMessageWaiters(mailbox)
  runtime.withdrawStaleChatMail([sourceMailbox])
  for (const id of result.dispatchIds) {
    runtime.botItems.dispatchChanged(id)
  }
  if (caller !== destination) {
    const items = result.itemNumbers.map((number) => `#${number}`).join(', ')
    db.insertMessage({
      from: formatOrcaSessionAddress(result.sourceSessionId),
      to: mailbox,
      runId: result.runId,
      type: 'status',
      subject: 'Worker coordination transferred to this chat',
      body: [
        `You now coordinate ${result.dispatchIds.map((id) => `dispatch:${id}`).join(', ')}.`,
        items ? `Items: ${items}.` : '',
        result.pendingQuestionIds.length
          ? `Unanswered questions: ${result.pendingQuestionIds.join(', ')}.`
          : '',
        'The worker keeps running; do not start it again.'
      ]
        .filter(Boolean)
        .join(' ')
    })
  }
  runtime.notifyMessageArrived(mailbox, 'status')
}

export const ORCHESTRATION_WORKER_TRANSFER_METHOD = defineOrchestrationMethod({
  name: 'orchestration.workerTransfer',
  access: { kind: 'localOnly', caller: 'from', targets: { dispatch: 'dispatch' } },
  ...notShared('workspace'),
  params: WorkerTransferParams,
  handler: async (params, { runtime, orchestrationCompatibilityEvidence, orchestrationCaller }) => {
    const caller = resolveOrchestrationCaller(runtime, {
      callerTerminalHandle: params.from,
      callerEvidence: orchestrationCompatibilityEvidence,
      callerSession: orchestrationCaller,
      requireStablePane: true
    })
    if (!caller.orcaSessionId) {
      refuse('transfer_forbidden', 'Only a bot’s chat can transfer a worker.')
    }
    const db = runtime.getOrchestrationDb()
    const plan = planWorkerTransfer(db, params.dispatch)
    const { bot, destination } = await admitChats(runtime, {
      caller: caller.orcaSessionId,
      source: plan.sourceSessionId,
      toChat: params.toChat
    })
    for (const party of [
      caller,
      { orcaSessionId: destination, paneKey: null, terminalHandle: null }
    ]) {
      const workerRefusal = workerRunBindingRefusal(db, party, plan.sourceRun.id, {
        takeover: false,
        bind: true
      })
      if (workerRefusal) {
        throw workerRefusal
      }
    }
    const linked = await linkedItems(
      runtime,
      bot,
      plan.dispatches.map((dispatch) => dispatch.id)
    )
    const result = await moveWithItems(runtime, bot, destination, linked, () =>
      transferWorker(db, {
        dispatchId: params.dispatch,
        alsoDispatchIds: linked.dispatchIds,
        to: destination
      })
    )
    const transferred = result.runId !== result.sourceRunId
    if (transferred) {
      announce(runtime, result, caller.orcaSessionId, destination)
    }
    return {
      transferred,
      runId: result.runId,
      previousRunId: result.sourceRunId,
      coordinator: formatOrcaSessionAddress(destination),
      dispatchIds: result.dispatchIds,
      taskIds: result.taskIds,
      itemNumbers: result.itemNumbers,
      pendingQuestionIds: result.pendingQuestionIds
    }
  }
})
