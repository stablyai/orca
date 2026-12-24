// The Items that track a transferred worker: which ones move with it, and putting them back.
import type { OrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { isOpenBotItemStatus } from '../../../../../../shared/bots/bot-items'
import type { Bot } from '../../../../../../shared/bot-types'
import { dispatchItemUid } from '../../../../../bots/bot-item-dispatch-facts'
import { botOfSession } from '../../../../../bots/bot-session-tabs'
import type { BotItemRecord } from '../../../../../bots/bot-items-schema'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { runCoordinatorKey } from '../../../../orchestration/addressing/orchestration-caller-identity'
import {
  planWorkerTransfer,
  type WorkerTransferPlan,
  type WorkerTransferResult
} from '../../../../orchestration/db/runs/worker-transfer'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'

export function refuse(code: string, message: string): never {
  throw new OrchestrationError(code, `${message} Nothing changed.`, { effectsApplied: false })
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

/** The plan and its Items, grown until neither names a Dispatch the other has not seen. */
export async function planWithItems(runtime: OrcaRuntimeService, bot: Bot, dispatchId: string) {
  const db = runtime.getOrchestrationDb()
  const seeds = new Set<string>()
  for (;;) {
    const plan = planWorkerTransfer(db, dispatchId, [...seeds])
    const linked = await linkedItems(
      runtime,
      bot,
      plan.dispatches.map((dispatch) => dispatch.id)
    )
    const seen = seeds.size
    linked.dispatchIds.forEach((id) => seeds.add(id))
    if (seeds.size === seen) {
      return { plan, linked }
    }
  }
}

/** An Item has one owning chat, so no live worker it tracks may stay with another chat of the bot. */
export function assertNoLinkedWorkerStays(
  runtime: OrcaRuntimeService,
  bot: Bot,
  plan: WorkerTransferPlan,
  linkedDispatchIds: readonly string[],
  destination: OrcaSessionId
): void {
  if (plan.sourceSessionId === destination) {
    return
  }
  const db = runtime.getOrchestrationDb()
  const moving = new Set(plan.dispatches.map((dispatch) => dispatch.id))
  for (const id of linkedDispatchIds) {
    const dispatch = moving.has(id) ? undefined : db.getDispatchContextById(id)
    if (dispatch?.status !== 'pending' && dispatch?.status !== 'dispatched') {
      continue
    }
    const run = db.getRunRaw(dispatch.run_id)
    const coordinator = run ? runCoordinatorKey(run).orcaSessionId : null
    if (
      coordinator &&
      coordinator !== destination &&
      botOfSession(runtime.bots, coordinator)?.id === bot.id
    ) {
      refuse(
        'transfer_unsupported',
        `Dispatch ${id} is tracked by the same Item but coordinated by another Run; transfer it or let it finish first.`
      )
    }
  }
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
    const stuck: string[] = []
    for (const item of moved) {
      try {
        await reassign(item, item.chatId, item.source)
      } catch {
        stuck.push(`#${item.number}`)
      }
    }
    if (stuck.length > 0) {
      throw new OrchestrationError(
        'transfer_items_not_restored',
        `The worker did not move, but Items ${stuck.join(', ')} could not be put back. Run the transfer again. Cause: ${error instanceof Error ? error.message : String(error)}`,
        { effectsApplied: true }
      )
    }
    throw error
  } finally {
    runtime.botItems.changed(moved)
  }
}
