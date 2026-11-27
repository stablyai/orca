// A run keeps its disclosures (whether it is open, and what was opened inside it) under its head
// row's id. When an older page grows a run at its start its head moves, so an ownership record
// keeps the id it was drawn under, and every structural build gives that id to the one run holding
// the record's owner row. A row is in exactly one run and a record has at most one owner, and the
// row named by an id always owns that id, so no two drawn runs ever share one.

import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'

export type NativeChatRunOwnership = {
  /** The named calls of the row that first held the id: where it went if that row was merged. */
  calls: readonly string[]
  /** The row that owned it at the last build, kept only while it still holds all of `calls`. */
  owner?: string
}

/** By disclosure id, oldest first. */
export type NativeChatRunOwnerships = ReadonlyMap<string, NativeChatRunOwnership>

export const NO_RUN_OWNERSHIPS: NativeChatRunOwnerships = new Map()

/** Records made a few pages back; one whose run is folded away keeps its id until it opens. */
const MAX_RUN_OWNERSHIPS = 64

/** A row's named tool calls; an unnamed or blank call can't be followed. For recording only. */
export function nativeChatNamedCallIds(message: NativeChatMessage): string[] {
  return message.blocks.flatMap((block) =>
    block.type === 'tool-call' && block.callId !== undefined && block.callId.trim() !== ''
      ? [block.callId]
      : []
  )
}

/** `owned` with `id` recorded for a run a page grew at its start. An id already recorded is never
 *  re-pointed; recording it again only makes it the newest under the cap. */
export function nativeChatRecordRunOwnership(
  owned: NativeChatRunOwnerships,
  id: string,
  calls: readonly string[]
): NativeChatRunOwnerships {
  const existing = owned.get(id)
  const next = new Map(owned)
  next.delete(id)
  next.set(id, existing ?? { calls })
  for (const oldest of next.keys()) {
    if (next.size <= MAX_RUN_OWNERSHIPS) {
      break
    }
    next.delete(oldest)
  }
  return next
}

/** Record ids by a key, held as one id (the usual case) or a short list. */
type IdIndex = Map<string, string | string[]>

function addTo(index: IdIndex, key: string, id: string): void {
  const held = index.get(key)
  index.set(key, held === undefined ? id : typeof held === 'string' ? [held, id] : [...held, id])
}

/** The ids an index holds under a key, as a list; only called for a key it holds. */
function idsOf(held: string | string[]): readonly string[] {
  return typeof held === 'string' ? [held] : held
}

/** Whether `row` holds every one of `calls`. */
function holdsAll(row: NativeChatMessage, calls: readonly string[]): boolean {
  return calls.every((callId) =>
    row.blocks.some((block) => block.type === 'tool-call' && block.callId === callId)
  )
}

export type NativeChatRunOwnershipEvidence = {
  /** Called for each loaded row, folded or quiet ones included, in the build's own row pass. */
  observe: (row: NativeChatMessage) => void
  /** After that pass: each record's owner row, by record id. */
  resolve: () => ReadonlyMap<string, string>
  /** In the build's drawn-slot pass: gives the slot the id its earliest owning member keeps. */
  assign: (slot: NativeChatTranscriptSlot) => void
}

/**
 * Ownership evidence for one structural build, gathered inside the build's existing passes; null
 * when nothing is kept. Each record's owner, in this order: the row whose id is the record's id;
 * else its cached owner, while that still holds all its calls; else the one row holding all its
 * calls; else none. Its index is sized by the records alone, and a row that is no candidate costs
 * only Map lookups.
 */
export function nativeChatRunOwnershipEvidence(
  owned: NativeChatRunOwnerships | undefined
): NativeChatRunOwnershipEvidence | null {
  if (!owned || owned.size === 0) {
    return null
  }
  const byFirstCall: IdIndex = new Map()
  const byCachedOwner: IdIndex = new Map()
  for (const [id, record] of owned) {
    const first = record.calls[0]
    if (first !== undefined) {
      addTo(byFirstCall, first, id)
    }
    if (record.owner !== undefined) {
      addTo(byCachedOwner, record.owner, id)
    }
  }
  const exact = new Set<string>()
  const cached = new Map<string, string>()
  // A record two rows both hold all the calls of leads nowhere (null).
  const holding = new Map<string, string | null>()
  const byRow = new Map<string, string>()
  return {
    observe: (row) => {
      if (owned.has(row.id)) {
        exact.add(row.id)
      }
      const viaCache = byCachedOwner.get(row.id)
      if (viaCache !== undefined) {
        for (const id of idsOf(viaCache)) {
          if (holdsAll(row, owned.get(id)!.calls)) {
            cached.set(id, row.id)
          }
        }
      }
      for (const block of row.blocks) {
        if (block.type !== 'tool-call' || block.callId === undefined) {
          continue
        }
        const viaCall = byFirstCall.get(block.callId)
        if (viaCall === undefined) {
          continue
        }
        for (const id of idsOf(viaCall)) {
          if (holdsAll(row, owned.get(id)!.calls)) {
            const seen = holding.get(id)
            holding.set(id, seen === undefined || seen === row.id ? row.id : null)
          }
        }
      }
    },
    resolve: () => {
      const owners = new Map<string, string>()
      for (const id of owned.keys()) {
        const owner = exact.has(id) ? id : (cached.get(id) ?? holding.get(id) ?? undefined)
        if (owner !== undefined) {
          owners.set(id, owner)
          // A row owning two records gives the one named after it, else the oldest.
          if (id === owner || !byRow.has(owner)) {
            byRow.set(owner, id)
          }
        }
      }
      return owners
    },
    assign: (slot) => {
      if (slot.kind !== 'message' || byRow.size === 0) {
        return
      }
      let id = byRow.get(slot.message.id)
      if (id === undefined && slot.workRun) {
        for (const member of slot.workRun) {
          id = byRow.get(member.id)
          if (id !== undefined) {
            break
          }
        }
      }
      if (id !== undefined && id !== slot.message.id) {
        slot.disclosureId = id
      }
    }
  }
}

/** `owned` after a build that used it: records it found no owner for go, cached owners follow
 *  where the build found them. `owned` itself when nothing changes. */
export function nativeChatSettleRunOwnerships(
  owned: NativeChatRunOwnerships,
  used: NativeChatRunOwnerships | undefined,
  owners: ReadonlyMap<string, string> | undefined
): NativeChatRunOwnerships {
  if (owned.size === 0 || !used || used.size === 0) {
    return owned
  }
  let next: Map<string, NativeChatRunOwnership> | null = null
  for (const [id, record] of owned) {
    if (!used.has(id)) {
      continue
    }
    const owner = owners?.get(id)
    if (owner === undefined || owner !== record.owner) {
      next ??= new Map(owned)
      if (owner === undefined) {
        next.delete(id)
      } else {
        next.set(id, { ...record, owner })
      }
    }
  }
  return next ?? owned
}
