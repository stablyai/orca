// Which of a bot's live workers a turn's live work reads: all of them, or, for a chat narrowed to its
// own context, the ones it is involved in.
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BotActiveWorkScope } from './bot-active-work-read'
import { botItemListScope, type BotItemAccess } from './bot-item-access'
import { chatRoot } from './bot-unanswered-question-note'
import type { BotWorkerSummary } from '../../shared/bots/bot-work-list'
import type { BotWorkAddress } from './bot-work-store'

const PAGE = 100

/** Only workers a turn of `chatIds`' chats started (a chat records its workers under the session it
 *  ran in, so a /clear successor's are matched by their root too). */
const startedIn =
  (chatIds: readonly string[]) =>
  (address: BotWorkAddress): boolean =>
    address.source === 'chat' &&
    (chatIds.includes(address.externalId) || chatIds.includes(chatRoot(address.externalId)))

/** The workers linked (as first linked, or as latest) to the open items of `chatIds`' chats: every
 *  open status, Planned included, each read to its end. */
async function linkedDispatches(
  runtime: OrcaRuntimeService,
  botId: string,
  access: BotItemAccess,
  chatIds: readonly string[]
): Promise<Set<string>> {
  const linked = new Set<string>()
  for (const status of ['working', 'waiting', 'needs_you', 'planned'] as const) {
    let cursor: { at: number; number: number } | undefined
    for (;;) {
      const { items } = await runtime.botItems.store().list({
        botId,
        statuses: [status],
        ...botItemListScope(access),
        chatIds,
        viaHandoff: true,
        limit: PAGE,
        skipCounts: true,
        ...(cursor ? { cursor } : {})
      })
      for (const view of await runtime.botItems.views(items)) {
        for (const link of view.links) {
          if (link.kind === 'dispatch') {
            linked.add(link.ref)
            linked.add(link.latest ?? link.ref)
          }
        }
      }
      const last = items.at(-1)
      if (items.length < PAGE || !last) {
        break
      }
      cursor = { at: last.lastActivityAt, number: last.number }
    }
  }
  return linked
}

/** The live workers a turn's live work reads. With `chatIds`: the chat's own workers, and any worker
 *  linked to one of its open items, whoever started it. */
export async function activeWorkersOf(
  runtime: OrcaRuntimeService,
  botId: string,
  scope: BotActiveWorkScope
): Promise<BotWorkerSummary[]> {
  if (!scope.workers) {
    return []
  }
  const { chatIds } = scope
  if (!chatIds) {
    return runtime.botWork.listActive(botId)
  }
  const started = startedIn(chatIds)
  const linked = await linkedDispatches(runtime, botId, scope.items, chatIds)
  // A linked worker's row may store the Dispatch its lineage began with while the item links a
  // follow-up, so with any link to match every row is read and matched by what it resolves to.
  return runtime.botWork.listActive(
    botId,
    linked.size > 0 ? undefined : (address) => started(address),
    (address, resolved, stored) => started(address) || linked.has(resolved) || linked.has(stored)
  )
}
