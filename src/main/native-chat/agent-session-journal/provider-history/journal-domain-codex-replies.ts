import {
  orderCodexReplies,
  type Occurrences,
  type Replay
} from './journal-domain-codex-reply-order'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import { CODEX_ASYNC_QUESTION_TOOL } from '#shared/native-chat/input/questions/codex-async-question-input'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { journalCanonicalItemId, journalVisibleItem } from '../history/journal-sql-item-reads'

export type CodexRepliesRead = {
  threadId: string
  turnId: string
  live?: boolean
  active?: boolean
  cancelled?: Int32Array
  messages: Map<number, string>
  replies: { index: number; text: string; details?: unknown[] | { questions: unknown[] } }[]
  ordinal: number
  last: number
}

function cardKey(label: string, details: unknown) {
  return JSON.stringify([label, details], (_key, value: unknown) =>
    isPlainRecord(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]])
        )
      : value
  )
}

type SavedReply = { label: string; text: string; structured: boolean }

/** An assistant message as a reply; an async question or images match by their content too. */
function savedReply(body: AgentJournalItemBody | undefined): SavedReply | undefined {
  if (body?.kind !== 'message' || body.role !== 'assistant') {
    return undefined
  }
  const block = body.blocks[0]
  const label = block?.type === 'text' ? block.text : ''
  const tool = body.blocks.find(
    (block) => block.type === 'tool-call' && block.name === CODEX_ASYNC_QUESTION_TOOL
  )
  const details =
    tool?.type === 'tool-call' ? tool.input : block?.type === 'image-ref' ? body.blocks : undefined
  if (details) {
    return { label, text: cardKey(label, details), structured: true }
  }
  return label ? { label, text: label, structured: false } : undefined
}

/** Whether the saved reply is the one the turn has at this slot, perhaps with one side cut short. */
function continuesReply(
  reply: Replay,
  saved: SavedReply,
  { live, active }: CodexRepliesRead,
  cards: ReadonlyMap<string, Occurrences>
): boolean {
  if (reply.structured !== saved.structured) {
    // The turn can name a card by its label alone.
    return saved.structured && reply.text === saved.label && !cards.has(saved.text)
  }
  return (
    reply.text === saved.text ||
    (!saved.structured &&
      ((!!active && reply.text.startsWith(saved.text)) ||
        (!!live && saved.text.startsWith(reply.text))))
  )
}

export function readCodexReplies({ db, prefix }: JournalSqlScope, request: CodexRepliesRead) {
  const { threadId, turnId, live, messages, replies: input, ordinal, last, cancelled } = request
  // Utility processes cannot receive a shared cancellation flag. Bound their scan locally.
  const deadline = performance.now() + 1_000
  const maxSlots = 16_384
  const check = () => {
    if (cancelled && Atomics.load(cancelled, 0)) {
      throw new Error('Codex reply matching cancelled')
    }
    if (!cancelled && performance.now() >= deadline) {
      throw new Error('history-workspace-too-large')
    }
  }
  check()
  const replies: Replay[] = input.map(({ index, text, details }) => ({
    index,
    text: details ? cardKey(text, details) : text,
    structured: !!details,
    matches: []
  }))
  const plain = new Map<string, Occurrences>()
  const cards = new Map<string, Occurrences>()
  const groups = (structured: boolean) => (structured ? cards : plain)
  for (const reply of replies) {
    groups(reply.structured).set(reply.text, { slots: [], earlier: [] })
  }
  let matched = 0
  const candidates = new Map<number, Replay[]>()
  const consider = (slot: number, reply: Replay) => {
    const list = candidates.get(slot) ?? []
    list.push(reply)
    candidates.set(slot, list)
  }
  for (const reply of replies) {
    const { index } = reply
    for (const slot of new Set([index, index + 1, index + last + 1 - ordinal, last])) {
      consider(slot, reply)
    }
  }
  const compatible = (a: string, b: string) => a.startsWith(b) || b.startsWith(a)
  const original = new Map(replies.map((reply) => [reply.index, reply]))
  let directPrefix = !!live
  let lastPlain = -1
  const inspect = (slot: number, body: AgentJournalItemBody | undefined) => {
    const direct = original.get(slot)
    // An empty live start still owns its slot while earlier messages have kept theirs.
    if (directPrefix && !direct && messages.get(slot) === 'agentMessage') {
      return
    }
    if (direct && !body) {
      // A hidden user message can leave a gap before a matching saved reply.
      direct.vacant = true
    }
    const saved = savedReply(body)
    if (!saved) {
      return
    }
    const { label, text, structured } = saved
    const prior = original.get(lastPlain)
    if (!structured) {
      lastPlain = slot
    } else if (prior && slot === (prior.afterCards ?? lastPlain + 1)) {
      prior.afterCards = slot + 1
    }
    // Reserve direct continuations before shifted matches can claim a separate async note.
    if (direct && continuesReply(direct, saved, request, cards)) {
      direct.slot = slot
      direct.preserve = structured || label.length >= direct.text.length
    } else {
      if (direct) {
        direct.plain = !structured && !direct.structured
        directPrefix = false
      }
      groups(structured).get(text)?.slots.push(slot)
    }
    const next = replies[matched]
    if (
      direct?.slot === slot
        ? next === direct
        : next?.text === text && next.structured === structured
    ) {
      matched++
      const following = replies[matched]
      if (following && next && next.index !== slot) {
        consider(slot + 1, following)
      }
    }
    for (const reply of candidates.get(slot) ?? []) {
      if (!structured && !reply.structured && compatible(reply.text, label)) {
        reply.matches.push({ slot, length: label.length })
      }
    }
  }

  // Match on the reader. Only the selected ordinals need to cross back to the host.
  const canonical = journalCanonicalItemId(db, prefix)
  const revisions = live ? new Map<number, number>() : undefined
  const bodyAt = (slot: number) => {
    check()
    const key = agentJournalItemKey({ provider: 'codex', threadId, turnId, ordinal: slot })
    const row = journalVisibleItem(db, prefix, canonical(key))
    if (row) {
      revisions?.set(slot, row.revision)
    }
    return row?.body
  }
  const lastDirect = Math.min(last, replies.at(-1)?.index ?? -1)
  if (lastDirect >= maxSlots) {
    throw new Error('history-workspace-too-large')
  }
  for (let index = 0; index <= lastDirect; index++) {
    inspect(index, bodyAt(index))
  }
  // A shortened response often carries only the tail. Probe it before decoding an older gap.
  const pending = replies.slice(matched)
  if (pending.length && pending.every((reply) => reply.slot === undefined && !reply.structured)) {
    const slots: number[] = []
    const start = Math.max(lastDirect + 1, last - 2 * pending.length + 1)
    for (let slot = last; slot >= start && slots.length < pending.length; slot--) {
      const body = bodyAt(slot)
      if (body?.kind !== 'message' || body.role !== 'assistant' || body.blocks.length !== 1) {
        continue
      }
      const text = body.blocks[0]
      if (text?.type === 'text' && text.text === pending[pending.length - 1 - slots.length]?.text) {
        slots.push(slot)
      }
    }
    if (slots.length === pending.length) {
      for (const reply of pending) {
        reply.slot = slots.pop()
        reply.preserve = true
      }
      matched = replies.length
    }
  }
  if (matched < replies.length && lastDirect < last) {
    const tail: number[] = []
    const query = db.prepare(`SELECT item_id FROM journal_items INDEXED BY journal_items_codex_turn
      WHERE session_id=? AND epoch=? AND hidden=0 AND codex_thread_id=? AND codex_turn_id=? AND message_role='assistant'`)
    let candidates = 0
    for (const row of query.iterate(...prefix, threadId, turnId)) {
      if (++candidates > maxSlots) {
        throw new Error('history-workspace-too-large')
      }
      check()
      const id = parseAgentJournalItemKey(String(row.item_id))
      if (id?.provider === 'codex' && id.ordinal > lastDirect && id.ordinal <= last) {
        tail.push(id.ordinal)
      }
    }
    tail.sort((a, b) => a - b)
    for (const slot of tail) {
      inspect(slot, bodyAt(slot))
      if (matched === replies.length) {
        break
      }
    }
  }
  check()
  const order = orderCodexReplies(request, original, plain, cards, lastPlain)
  return {
    ...order,
    replies: order.replies.map((reply) => ({ ...reply, revision: revisions?.get(reply.slot) ?? 0 }))
  }
}
