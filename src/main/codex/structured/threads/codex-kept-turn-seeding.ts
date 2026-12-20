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

type MessageReads = Pick<StructuredAgentSessionHistoryJournal['reads'], 'itemBody'>
type ReportReadError = (threadId: string, error: unknown) => void

export class KeptMessageOrderError extends Error {
  override readonly name = 'KeptMessageOrderError'

  constructor(
    readonly threadId: string,
    cause: unknown
  ) {
    super(
      "Orca couldn't read this chat's saved messages to restore their order. Send again to reconnect.",
      { cause }
    )
  }
}

/** The chat's saved row for one of its turns: its start and opener, as the live run wrote them. */
export type SavedTurnTiming = (
  turnId: string
) => Promise<Omit<CodexKeptTurnState, 'id' | 'running'>>

/** A saved turn row's start and opener; none when unread (its end then writes Codex's facts). */
export function savedTurnTiming(reads: MessageReads, sessionId: string): SavedTurnTiming {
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
export async function seedKeptTurns(
  translator: Pick<CodexJournalTranslator, 'seedTurnOrdinals' | 'seedRunningItems'>,
  turns: readonly KeptCodexTurn[],
  reads?: MessageReads,
  onError?: ReportReadError
): Promise<void> {
  for (const turn of turns) {
    const { threadId, turnId, items } = turn
    // A command still running (a background one outlives its turn) streams on after the reattach.
    const running = items.filter(
      (item) => item.type === 'commandExecution' && item.status === 'inProgress'
    )
    const identities = translator.seedRunningItems(threadId, turnId, running)
    turn.running = running.map((item, i) => ({ itemId: item.id, identity: identities[i]! }))
    const messages = items.filter((item) => isCodexMessageItemType(item.type))
    const ids = messages.map((item) => item.id)
    const pending =
      reads && messages.some((item) => item.delivery === 'async')
        ? await restoreMessageOrder(turn, messages, ids, reads, onError)
        : undefined
    translator.seedTurnOrdinals(threadId, turnId, ids, pending)
  }
}

// A fresh point read can replace a failed reader. Guessing the order could overwrite an update.
async function readOrderItem(
  reads: MessageReads,
  threadId: string,
  key: string,
  onError?: ReportReadError
) {
  try {
    return await reads.itemBody(key)
  } catch (error) {
    onError?.(threadId, error)
  }
  try {
    return await reads.itemBody(key)
  } catch (cause) {
    throw new KeptMessageOrderError(threadId, cause)
  }
}

async function restoreMessageOrder(
  turn: KeptCodexTurn,
  messages: KeptCodexTurn['items'],
  ids: string[],
  reads: MessageReads,
  onError?: ReportReadError
): Promise<number | undefined> {
  const { threadId, turnId } = turn
  // Codex lists updates by completion. Only move a reply past updates saved after its start.
  let firstUpdate = 0
  for (let index = 0; index <= messages.length; index++) {
    const item = messages[index]
    if (item?.delivery === 'async') {
      continue
    }
    // A running snapshot can list the updates but omit the stream they overtook.
    if (item?.type === 'agentMessage' || (!item && turn.status === 'inProgress')) {
      let ordinal = index
      while (ordinal > firstUpdate) {
        const key = agentJournalItemKey({ provider: 'codex', threadId, turnId, ordinal })
        const saved = await readOrderItem(reads, threadId, key, onError)
        if (
          saved?.kind !== 'message' ||
          saved.role !== 'assistant' ||
          saved.asyncDelivery !== true
        ) {
          break
        }
        if (item) {
          ids[ordinal] = ids[ordinal - 1]!
        }
        ordinal--
      }
      if (item) {
        ids[ordinal] = item.id
      } else if (ordinal < index) {
        return ordinal
      }
    }
    firstUpdate = index + 1
  }
  return undefined
}
