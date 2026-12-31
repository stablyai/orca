import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { WorkerStartReceipt } from '#shared/orchestration/workers/orchestration-worker-start-result'
import type { RuntimeBotsPart } from '../../../../../agent-session/runtime-bots-part'
import type { RuntimeOrchestrationPart } from '../../../../../orchestration/runtime-orchestration-part'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { botOfSession } from '../../../../../../bots/chats/bot-session-tabs'

/** Whether a started worker stays open after it reports when the caller asked nothing. A worker in its
 *  own new workspace is that workspace's chat, so it stays; one a bot's chat started (itself, or through
 *  a worker of its own) closes, since the bot follows that work on its items. */
export function workerKeepOpenByDefault(
  db: OrchestrationDb,
  worktree: string | undefined,
  dispatchId: string,
  isBotChat: (sessionId: string) => boolean
): boolean {
  if (worktree !== 'new-child' && worktree !== 'new-top-level') {
    return false
  }
  return !startedForBot(db, dispatchId, isBotChat)
}

/** The same default for a worker whose Dispatch lives on the server that runs it, decided here from
 *  the same records a local start uses: the calling chat, and the Dispatch of the worker that is
 *  calling (terminal or chat), since that server does not know this host's bots. */
export function coordinatorKeepOpenByDefault(
  db: OrchestrationDb,
  worktree: string | undefined,
  caller: { orcaSessionId: string | null; creatorDispatchId: string | null },
  isBotChat: (sessionId: string) => boolean
): boolean {
  if (worktree !== 'new-child' && worktree !== 'new-top-level') {
    return false
  }
  if (caller.orcaSessionId && isBotChat(caller.orcaSessionId)) {
    return false
  }
  return !(caller.creatorDispatchId && startedForBot(db, caller.creatorDispatchId, isBotChat))
}

// Walks the recorded creators up to the root coordinator, whose session is the Run's when unrecorded.
export function startedForBot(
  db: OrchestrationDb,
  dispatchId: string,
  isBotChat: (sessionId: string) => boolean
): boolean {
  const seen = new Set<string>()
  let id: string | null = dispatchId
  while (id && !seen.has(id) && seen.size < 100) {
    seen.add(id)
    const context = db.dispatches.getDispatchContextById(id)
    if (!context) {
      return false
    }
    const session =
      context.creator_orca_session_id ??
      (context.creator_dispatch_id
        ? null
        : db.runs.getRun(context.run_id)?.coordinator_orca_session_id)
    if (session && isBotChat(session)) {
      return true
    }
    id = context.creator_dispatch_id
  }
  return false
}

/** Tells the CLI whether to keep the worker open when it asked nothing; older CLIs ignore it. */
export function withKeepOpenDefault<T>(
  runtime: {
    parts: {
      bots: Pick<RuntimeBotsPart, 'records'>
      orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'>
    }
  },
  worktree: string | undefined,
  receipt: T
): T {
  if (!receipt || typeof receipt !== 'object' || !('dispatchId' in receipt)) {
    return receipt
  }
  const { dispatchId } = receipt
  if (typeof dispatchId !== 'string') {
    return receipt
  }
  const keepOpenByDefault = workerKeepOpenByDefault(
    runtime.parts.orchestration.getOrchestrationDb(),
    worktree,
    dispatchId,
    (sessionId) => botOfSession(runtime.parts.bots.records, sessionId) !== null
  )
  return { ...receipt, keepOpenByDefault } satisfies AddedReplyField<
    WorkerStartReceipt,
    'keepOpenByDefault'
  >
}
