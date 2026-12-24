import type { CodexRepliesRead } from './journal-domain-codex-replies'

export type Occurrences = { slots: number[]; earlier: number[] }

export type Replay = {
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

export function orderCodexReplies(
  { live, active, ordinal, last, messages }: CodexRepliesRead,
  original: Map<number, Replay>,
  plain: Map<string, Occurrences>,
  cards: Map<string, Occurrences>,
  lastPlain: number
) {
  const replies = [...original.values()]
  const groups = (structured: boolean) => (structured ? cards : plain)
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
