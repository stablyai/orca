// A run keeps its disclosures (whether it is open, and what was opened inside it) under its head
// row's id. When an older page grows a run at its start its head moves, so an ownership record
// keeps the id it was drawn under, and every structural build gives that id to the one run holding
// the record's owner row. A row is in exactly one run and a record has at most one owner, and the
// row named by an id always owns that id, so no two drawn runs ever share one. A record only ever
// goes to a row that was in its run: one holding its calls when it was made, or that run's own
// continuation at a later page's seam.

import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatCallIdentities } from '../../../../../../shared/native-chat/tools/native-chat-call-identity'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'

export type NativeChatRunOwnership = {
  /** The call identities (provider id and input) of the row that first held the id, repeats kept. */
  calls: readonly string[]
  /** The rows that may own it besides the one it names: those of its run holding all of `calls`
   *  when it was made, and that run's continuations at later pages' seams. */
  rows: readonly string[]
  /** The row that owned it at the last build, kept only while it still holds all of `calls`. */
  owner?: string
}

/** By disclosure id, oldest first. */
export type NativeChatRunOwnerships = ReadonlyMap<string, NativeChatRunOwnership>

export const NO_RUN_OWNERSHIPS: NativeChatRunOwnerships = new Map()

/** Records made a few pages back; one whose run is folded away keeps its id until it opens. */
const MAX_RUN_OWNERSHIPS = 64

/** Rows a record keeps as possible owners; each page's seam adds at most one. */
const MAX_OWNER_ROWS = 8

/** Whether `row` holds every one of `calls`, each as many times as `calls` names it. */
export function nativeChatHoldsCalls(row: NativeChatMessage, calls: readonly string[]): boolean {
  if (calls.length === 0) {
    return false
  }
  const held = new Map<string, number>()
  for (const identity of nativeChatCallIdentities(row)) {
    held.set(identity, (held.get(identity) ?? 0) + 1)
  }
  for (const identity of calls) {
    const left = held.get(identity) ?? 0
    if (left === 0) {
      return false
    }
    held.set(identity, left - 1)
  }
  return true
}

function capped(next: Map<string, NativeChatRunOwnership>): NativeChatRunOwnerships {
  for (const oldest of next.keys()) {
    if (next.size <= MAX_RUN_OWNERSHIPS) {
      break
    }
    next.delete(oldest)
  }
  return next
}

/** `owned` with `id` recorded for a run a page grew at its start. An id already recorded is never
 *  re-pointed or widened; recording it again only makes it the newest under the cap. */
export function nativeChatRecordRunOwnership(
  owned: NativeChatRunOwnerships,
  id: string,
  record: Pick<NativeChatRunOwnership, 'calls' | 'rows'>
): NativeChatRunOwnerships {
  const next = new Map(owned)
  next.delete(id)
  next.set(id, owned.get(id) ?? record)
  return capped(next)
}

/** `owned` after a page that continued the window at its seam: a record its first row could own
 *  may also be owned by the row now holding it (`successor`, when a read merged it into an earlier
 *  row). `owned` itself when no record is touched. */
export function nativeChatContinueRunOwnerships(
  owned: NativeChatRunOwnerships,
  first: string,
  successor: string
): NativeChatRunOwnerships {
  if (first === successor || owned.size === 0) {
    return owned
  }
  let next: Map<string, NativeChatRunOwnership> | null = null
  for (const [id, record] of owned) {
    if ((id === first || record.rows.includes(first)) && !record.rows.includes(successor)) {
      next ??= new Map(owned)
      next.set(id, { ...record, rows: [...record.rows, successor].slice(-MAX_OWNER_ROWS) })
    }
  }
  return next ?? owned
}

/** Record ids by a row, held as one id (the usual case) or a short list. */
type IdIndex = Map<string, string | string[]>

function addTo(index: IdIndex, key: string, id: string): void {
  const held = index.get(key)
  index.set(key, held === undefined ? id : typeof held === 'string' ? [held, id] : [...held, id])
}

/** The ids an index holds under a key, as a list; only called for a key it holds. */
function idsOf(held: string | string[]): readonly string[] {
  return typeof held === 'string' ? [held] : held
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
 * else its cached owner, while that may own it and holds all its calls; else the one row that may
 * own it holding all its calls; else none. Its index holds only the records' possible owners, so
 * any other row costs two Map lookups.
 */
export function nativeChatRunOwnershipEvidence(
  owned: NativeChatRunOwnerships | undefined
): NativeChatRunOwnershipEvidence | null {
  if (!owned || owned.size === 0) {
    return null
  }
  const byOwnerRow: IdIndex = new Map()
  for (const [id, record] of owned) {
    for (const row of record.rows) {
      addTo(byOwnerRow, row, id)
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
      const candidates = byOwnerRow.get(row.id)
      if (candidates === undefined) {
        return
      }
      for (const id of idsOf(candidates)) {
        const record = owned.get(id)!
        if (!nativeChatHoldsCalls(row, record.calls)) {
          continue
        }
        if (record.owner === row.id) {
          cached.set(id, row.id)
        }
        const seen = holding.get(id)
        holding.set(id, seen === undefined || seen === row.id ? row.id : null)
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

/** `owned` after a build that used it: cached owners follow where the build found them, and
 *  (unless `keepUnowned`) records it found no owner for go. `owned` itself when nothing changes. */
export function nativeChatSettleRunOwnerships(
  owned: NativeChatRunOwnerships,
  used: NativeChatRunOwnerships | undefined,
  owners: ReadonlyMap<string, string> | undefined,
  keepUnowned = false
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
    if (owner === undefined ? !keepUnowned : owner !== record.owner) {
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
