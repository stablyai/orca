import { matchCodexHelperReplies } from '../../history/journal-views/codex-history-replies'
import type { RestoredHelperReplies } from '../../history/journal-views/codex-history-helper-import'
import type {
  CodexJournalTranslator,
  CodexKeptTurnState
} from '../journal/codex-structured-journal-contracts'
import { codexTurnLifecycleIdentity } from '../journal/codex-structured-journal-translation-turns'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { StructuredAgentSessionHistoryJournal } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import { isCodexMessageItemType } from '../items/codex-thread-item-identity'
import type { KeptCodexTurn } from './codex-kept-turn-ordinals'

/** The chat's saved row for one of its turns: its start and opener, as the live run wrote them. */
export type SavedTurnTiming = (
  turnId: string
) => Promise<Omit<CodexKeptTurnState, 'id' | 'running'>>

/** A saved turn row's start and opener; none when unread (its end then writes Codex's facts). */
export function savedTurnTiming(
  reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'itemBody'>,
  sessionId: string
): SavedTurnTiming {
  return async (turnId) => {
    const key = agentJournalItemKey(codexTurnLifecycleIdentity(sessionId, turnId))
    const turn = readAgentJournalTurn((await reads.itemBody(key).catch(() => null)) ?? undefined)
    if (!turn) {
      return {}
    }
    const { startedAt, requestedAt, userItemId } = turn
    return {
      ...(startedAt !== undefined ? { startedAt } : {}),
      // Earliest: no opener read in this run can predate the one the live run saw.
      ...(requestedAt !== undefined && userItemId
        ? { requestOrigin: { requestedAt, sequence: 0, userItemId } }
        : {})
    }
  }
}

/** A latest turn's messages keep the live run's numbering; its running commands keep their rows. */
export function seedKeptTurn(
  translator: Pick<CodexJournalTranslator, 'seedTurnOrdinals' | 'seedRunningItems'>,
  turn: KeptCodexTurn
): void {
  const { threadId, turnId, items } = turn
  // A command still running (a background one outlives its turn) streams on after the reattach.
  const running = items.filter(
    (item) => item.type === 'commandExecution' && item.status === 'inProgress'
  )
  const identities = translator.seedRunningItems(threadId, turnId, running)
  turn.running = running.map((item, i) => ({ itemId: item.id, identity: identities[i]! }))
  // A turn that finished while detached still replays its last messages, numbered as live.
  translator.seedTurnOrdinals(
    threadId,
    turnId,
    items.filter((item) => isCodexMessageItemType(item.type)).map((item) => item.id)
  )
}

// The latest snapshot can have advanced since the full history read.
export async function seedKeptReplies(
  translator: Pick<CodexJournalTranslator, 'seedTurnOrdinals'>,
  { threadId, turnId, items }: KeptCodexTurn,
  order: RestoredHelperReplies,
  signal?: AbortSignal
) {
  const messages = items.filter((item) => isCodexMessageItemType(item.type))
  const byIndex = new Map(messages.entries())
  const check = () => signal?.throwIfAborted()
  const { replies } = await matchCodexHelperReplies(
    { threadId, turnId, reads: order.reads, live: true, signal, check },
    byIndex,
    messages.length,
    order.next - 1
  )
  // A retry may replace a draft and continue. Keep a full transcript direct unless a saved ordinal shifted forward.
  if (
    messages.length >= order.next &&
    replies.every(({ index, slot }) => slot <= index || slot >= order.next)
  ) {
    return
  }
  const positions = new Map(replies.map(({ index, slot }) => [index, slot]))
  const used = new Set(positions.values())
  let unused = order.next
  let furthest = -1
  const slots = messages.map((item, index) => {
    const assigned = positions.get(index)
    if (assigned !== undefined) {
      furthest = Math.max(furthest, assigned)
    }
    const slot =
      assigned ??
      (used.has(index) || (index < furthest && item.type === 'agentMessage') ? order.next : index)
    return slot < order.next ? slot : unused++
  })
  // A contiguous prefix already has the live numbering, including the next buffered reply.
  if ((!order.shifted || replies.length) && slots.every((slot, index) => slot === index)) {
    return
  }
  translator.seedTurnOrdinals(
    threadId,
    turnId,
    messages.map((item) => item.id),
    { next: unused, slots }
  )
}
