// What orchestration's own records say about workers started for items: the item a Dispatch was
// started for (`worker-start --item`), the chat that started it, and a Dispatch's lineage.
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { Bot } from '../../shared/bot-types'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import type { BotItemLinkInput } from './bot-items-input'
import {
  lineageLiveSession,
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { isBotOwnChat, isStructuredWorkerSession } from './bot-own-chat'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'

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

/**
 * The bot whose chat started the worker this session is, through any follow-ups: a worker inherits
 * its starter's account. Null for a plain chat (even one sharing the worker's workspace), when no bot's
 * chat started the worker. A worker with no Dispatch recorded yet, while a bot pins an account, throws:
 * the binding is unknown, so the launch refuses and can be retried, rather than following the host.
 */
export function workerStarterBotId(
  db: OrchestrationDb,
  record: { sessionId: string; location: { workspaceId: string } },
  bots: readonly Bot[],
  records: AgentSessionRecordReader | null = readAgentSessionRecordStore()
): string | null {
  if (
    !records ||
    !isOrcaSessionId(record.sessionId) ||
    !isStructuredWorkerSession(record.sessionId, db, records)
  ) {
    return null
  }
  // The worker's own Dispatch, when its session is bound to one; a workspace may hold other bots' Dispatches.
  const dispatchId =
    db.getDispatchIdForAssigneeSession(canonicalOrcaSessionId(record.sessionId, records)) ??
    db.getLatestWorkerDispatchIdForWorktree(record.location.workspaceId)
  if (!dispatchId && bots.some((bot) => bot.account)) {
    throw new Error(
      'This worker\u2019s Dispatch is not recorded yet, so its account is not known. Start the chat again in a moment.'
    )
  }
  for (const id of dispatchId ? lineageAncestors(db, dispatchId) : []) {
    const botId = dispatchStarterBotId(db, id, bots, records)
    if (botId) {
      return botId
    }
  }
  return null
}
