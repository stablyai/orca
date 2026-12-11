// What orchestration's own records say about workers started for items: the item a Dispatch was
// started for (`worker-start --item`), the chat that started it, and a Dispatch's lineage.
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { batchResolveWorkerLineages } from '../runtime/orchestration/db/dispatch-context/batch-worker-lineage'
import type { Bot } from '../../shared/bot-types'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import type { BotItemLinkInput } from './bot-items-input'
import {
  lineageLiveSession,
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { isBotOwnChat } from './bot-own-chat'

const ORIGIN_PREFIX = 'bot-item:'

/** The item a Dispatch was started for (a retry or follow-up keeps its earlier start's). */
export function dispatchItemUid(db: OrchestrationDb, dispatchId: string): string | null {
  const ref = db.getDispatchContextById(dispatchId)?.origin_ref ?? null
  return ref?.startsWith(ORIGIN_PREFIX) ? ref.slice(ORIGIN_PREFIX.length) : null
}

/** A Dispatch and the ones it follows up, newest first. */
export function lineageAncestors(db: OrchestrationDb, dispatchId: string): string[] {
  const seen: string[] = []
  let id: string | null = dispatchId
  while (id && !seen.includes(id) && seen.length < 100) {
    seen.push(id)
    id = db.getDispatchContextById(id)?.follow_up_of_dispatch_id ?? null
  }
  return seen
}

export function dispatchItemLinkRefs(db: OrchestrationDb, dispatchId: string): string[] {
  const rows = db.db
    .prepare(
      `WITH RECURSIVE chain(id, via_terminal) AS (
         SELECT ?, 0
         UNION
         SELECT d.follow_up_of_dispatch_id, chain.via_terminal
         FROM chain JOIN dispatch_contexts d ON d.id = chain.id
         WHERE d.follow_up_of_dispatch_id IS NOT NULL
         UNION
         SELECT prior.dispatch_id, 1
         FROM chain
         JOIN worker_terminal_resources r ON r.owner_dispatch_id = chain.id
         JOIN worker_terminal_resource_prior_owners prior ON prior.resource_id = r.id
       )
       SELECT id, MIN(via_terminal) AS via_terminal FROM chain GROUP BY id`
    )
    .all(dispatchId)
  const refs: string[] = []
  const former: string[] = []
  for (const row of rows) {
    if (row.via_terminal === 1) {
      former.push(String(row.id))
    } else {
      refs.push(String(row.id))
    }
  }
  if (former.length) {
    // A former owner may have continued elsewhere. Use the same latest dispatch as the item view.
    const { lineages } = batchResolveWorkerLineages(db, former)
    for (const ref of former) {
      if (lineages.get(ref)?.latest.id === dispatchId) {
        refs.push(ref)
      }
    }
  }
  return refs
}

/** The first Dispatch of the follow-up chain a Dispatch belongs to: every step of one worker shares it. */
function dispatchChainRoot(db: OrchestrationDb, dispatchId: string): string {
  return lineageAncestors(db, dispatchId).at(-1) ?? dispatchId
}

/** The links worth adding: a Dispatch on a follow-up chain already linked (or linked earlier in the
 *  same list) is that worker again. */
export function linksOutsideLinkedChains(
  db: OrchestrationDb,
  linked: readonly BotItemLinkInput[],
  links: readonly BotItemLinkInput[]
): BotItemLinkInput[] {
  if (!links.some((link) => link.kind === 'dispatch')) {
    return [...links]
  }
  const chains = new Set(
    linked.flatMap((link) => (link.kind === 'dispatch' ? [dispatchChainRoot(db, link.ref)] : []))
  )
  return links.filter((link) => {
    if (link.kind !== 'dispatch') {
      return true
    }
    const chain = dispatchChainRoot(db, link.ref)
    const known = chains.has(chain)
    chains.add(chain)
    return !known
  })
}

/** The chat whose worker-start made a Dispatch: its live session, and the chat id its writes keep. */
export function dispatchStarter(
  db: OrchestrationDb,
  dispatchId: string,
  chatRoot: (sessionId: string) => string
): { sessionId: string; chatId: string } | null {
  const creator = db.getDispatchContextById(dispatchId)?.creator_orca_session_id
  const records = creator ? readAgentSessionRecordStore() : null
  const live = creator && records ? lineageLiveSession(records, creator) : null
  return creator && live ? { sessionId: live.sessionId, chatId: chatRoot(creator) } : null
}

/** The agent whose own chat started a Dispatch; a worker running in its home folder is not it. */
export function dispatchStarterBotId(
  db: OrchestrationDb,
  dispatchId: string,
  bots: readonly Bot[],
  records: AgentSessionRecordReader | null = readAgentSessionRecordStore()
): string | null {
  const creator = db.getDispatchContextById(dispatchId)?.creator_orca_session_id
  const record = creator ? records?.getRecord(creator) : null
  return record && records && isBotOwnChat(record, db, records)
    ? (botOfHomeWorkspace(bots, record.location.workspaceId)?.id ?? null)
    : null
}
