import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../../shared/native-chat/input/questions/codex-async-question-input'
import { isPlainRecord } from '../../../shared/validation/plain-record'
import type { JournalSqlScope } from './journal-sql-scope'
import { journalCanonicalItemId, journalVisibleItem } from './journal-sql-item-reads'

export type CodexRepliesRead = {
  threadId: string
  turnId: string
  live?: boolean
  active?: boolean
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

export function readCodexReplies(
  { db, prefix }: JournalSqlScope,
  { threadId, turnId, live, active, messages, replies: input, ordinal, last }: CodexRepliesRead
) {
  const replies: Replay[] = input.map(({ index, text, details }) => ({
    index,
    text: details ? cardKey(text, details) : text,
    structured: !!details,
    matches: []
  }))
  type Occurrences = { slots: number[]; earlier: number[] }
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
    if (body?.kind !== 'message' || body.role !== 'assistant') {
      return
    }
    const block = body.blocks[0]
    const label = block?.type === 'text' ? block.text : ''
    const tool = body.blocks.find(
      (block) => block.type === 'tool-call' && block.name === CODEX_ASYNC_QUESTION_TOOL
    )
    const details =
      tool?.type === 'tool-call'
        ? tool.input
        : block?.type === 'image-ref'
          ? body.blocks
          : undefined
    const structured = !!details
    if (!label && !structured) {
      return
    }
    const prior = original.get(lastPlain)
    if (!structured) {
      lastPlain = slot
    } else if (prior && slot === (prior.afterCards ?? lastPlain + 1)) {
      prior.afterCards = slot + 1
    }
    const text = structured ? cardKey(label, details) : label
    // Reserve direct continuations before shifted matches can claim a separate async note.
    if (
      direct &&
      ((direct.text === text && direct.structured === structured) ||
        (structured && !direct.structured && direct.text === label && !cards.has(text)) ||
        (!structured &&
          !direct.structured &&
          ((active && direct.text.startsWith(label)) || (live && label.startsWith(direct.text)))))
    ) {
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
  const bodyAt = (slot: number) => {
    const key = agentJournalItemKey({ provider: 'codex', threadId, turnId, ordinal: slot })
    return journalVisibleItem(db, prefix, canonical(key))?.body
  }
  const lastDirect = Math.min(last, replies.at(-1)?.index ?? -1)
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
    for (const row of query.iterate(...prefix, threadId, turnId)) {
      const id = parseAgentJournalItemKey(String(row.item_id))
      if (id?.provider === 'codex' && id.ordinal > lastDirect && id.ordinal <= last) {
        tail.push(id.ordinal)
      }
    }
    for (const slot of tail.sort((a, b) => a - b)) {
      inspect(slot, bodyAt(slot))
      if (matched === replies.length) {
        break
      }
    }
  }
  // Structured cards can arrive asynchronously without moving the surrounding prose.
  for (const { slots } of [...plain.values(), ...cards.values()]) {
    slots.reverse()
  }
  let ceiling = last + 1
  const reverse = replies.toReversed()
  for (const reply of reverse) {
    if (reply.slot === reply.index) {
      ceiling = reply.index
    }
    reply.ceiling = ceiling
  }
  let previous = -1
  const occupied = new Set<number>()
  for (const reply of replies) {
    const group = groups(reply.structured).get(reply.text)!
    while (!reply.structured && group.slots.length && group.slots.at(-1)! <= previous) {
      group.earlier.push(group.slots.pop()!)
    }
    const ordered = !reply.plain || (group.slots.at(-1) ?? Infinity) < reply.ceiling!
    const slot =
      reply.slot ??
      (ordered ? group.slots.pop() : undefined) ??
      (live ? undefined : group.earlier.pop())
    if (slot !== undefined) {
      reply.preserve ??= true
      occupied.add(slot)
      reply.slot = slot
      if (!reply.structured) {
        previous = Math.max(previous, slot)
      }
    }
  }
  // Exact replies bound where an unfinished message can grow.
  ceiling = last + 1
  let aligned = false
  for (const reply of reverse) {
    if (reply.slot !== undefined) {
      aligned = reply.slot === reply.index
      if (!reply.structured) {
        ceiling = reply.slot
      }
    } else {
      reply.ceiling = ceiling
      reply.anchored = aligned
    }
  }
  let floor = -1
  let next = last + 1
  for (const reply of replies) {
    if (reply.slot === undefined) {
      let best: { slot: number; length: number } | undefined
      for (const candidate of reply.matches) {
        if (
          candidate.slot <= floor ||
          candidate.slot >= reply.ceiling! ||
          occupied.has(candidate.slot)
        ) {
          continue
        }
        // Prefer the original slot, then transcript order. A later async note can share the prefix.
        if (candidate.slot === reply.index) {
          best = candidate
          break
        }
        best ??= candidate
      }
      const editable = last === ordinal || lastPlain < ordinal || reply.anchored
      const prior = reply.index - 1
      const direct = prior < 0 ? reply.anchored : original.get(prior)?.slot === prior
      // A retry after a direct prefix can replace the draft before an independent async note.
      if (
        reply.plain &&
        best?.slot !== reply.index &&
        !occupied.has(reply.index) &&
        reply.index < reply.ceiling! &&
        floor < reply.index &&
        (direct || messages.get(prior) === 'userMessage') &&
        ((direct && active) || editable || reply.afterCards === reply.ceiling)
      ) {
        reply.slot = reply.index
      } else if (best) {
        reply.slot = best.slot
        reply.preserve = best.length > reply.text.length && (!!active || best.slot !== reply.index)
      }
    }
    if (reply.slot !== undefined && !reply.structured) {
      floor = Math.max(floor, reply.slot)
      occupied.add(reply.slot)
    }
  }
  // Reuse exact text outside a draft's bounds if no draft could take it.
  for (const reply of replies) {
    if (reply.slot === undefined && reply.plain) {
      const spare = plain.get(reply.text)!.slots
      while (spare.length && occupied.has(spare.at(-1)!)) {
        spare.pop()
      }
      reply.slot = spare.pop()
      reply.preserve = reply.slot !== undefined
    }
  }
  return {
    replies: replies.map(({ index, slot, preserve, structured, vacant }) => ({
      index,
      slot: slot ?? (vacant ? index : next++),
      preserve,
      structured
    })),
    next
  }
}
type Replay = {
  index: number
  text: string
  structured: boolean
  afterCards?: number
  vacant?: boolean
  plain?: boolean
  slot?: number
  preserve?: boolean
  ceiling?: number
  anchored?: boolean
  matches: { slot: number; length: number }[]
}
