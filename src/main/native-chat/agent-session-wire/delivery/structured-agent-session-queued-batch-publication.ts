import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type {
  AgentSessionQueueBatchBlock,
  AgentSessionQueuedMessage
} from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'
import { queueBatchCompatibility } from '../../../../shared/agent-session/view/structured-agent-session-queue-batch'
import { queuedMessageShowsAsCard } from '../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { queuedMessageIsWaitingAgentMail } from '../../../../shared/agent-session/view/structured-agent-session-waiting-agent-mail'

const batchSourceLists = new WeakMap<AgentSessionQueuedMessage[], AgentSessionQueuedMessage[]>()

export const queueBatchSourceList = (cards: AgentSessionQueuedMessage[]) =>
  batchSourceLists.get(cards) ?? cards
const batchMemos = new WeakMap<
  AgentSessionQueuedMessage[],
  {
    key: string
    compatibility: AgentSessionQueueBatchBlock | undefined
    block: AgentSessionQueueBatchBlock | undefined
    list: AgentSessionQueuedMessage[]
  }
>()

export function publishBatchBlock(
  { list, rows }: { list: AgentSessionQueuedMessage[]; rows: QueuedMessageRow[] },
  paused: boolean,
  record: Pick<AgentSessionRecord, 'provider' | 'providerSwitchedAtFence'> | null,
  currentBlock: AgentSessionQueueBatchBlock | undefined,
  picksApply: boolean
): AgentSessionQueuedMessage[] {
  const first = list[0]
  if (!first?.batchRevision) {
    return list
  }
  const key = `${Number(paused)}:${record?.provider ?? ''}:${Number(picksApply)}:${record?.providerSwitchedAtFence ?? ''}`
  const prior = batchMemos.get(list)
  const same = prior?.key === key
  let compatibility = prior?.compatibility
  if (!same) {
    const shown = new Set(
      list
        .filter((c) => queuedMessageShowsAsCard(c, paused) && !queuedMessageIsWaitingAgentMail(c))
        .map((c) => c.messageId)
    )
    compatibility = queueBatchCompatibility(
      rows.filter((r) => shown.has(r.messageId)),
      record?.provider,
      picksApply,
      record?.providerSwitchedAtFence
    ).block
  }
  const block = currentBlock ?? compatibility
  if (same && prior.block === block) {
    return prior.list
  }
  const next = !block
    ? list
    : prior?.block === block
      ? prior.list
      : [{ ...first, batchBlock: block }, ...list.slice(1)]
  if (next !== list) {
    batchSourceLists.set(next, list)
  }
  batchMemos.set(list, { key, compatibility, block, list: next })
  return next
}
