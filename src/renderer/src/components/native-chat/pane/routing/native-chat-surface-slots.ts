import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'

export type StructuredAgentSessionTab = Tab & {
  contentType: 'agent-session'
  agentSessionAgent: NonNullable<Tab['agentSessionAgent']>
}

export type ShownNativeChatSurfaceEntry = {
  worktreeId: string
  tab: StructuredAgentSessionTab
  groupId: string
  owner: string
  isActive: boolean
  isFocusedGroup: boolean
  preparingHandoff: boolean
  hasSplitGroups: boolean
  /** Pending worktree creation id while its draft is handed off to this chat. */
  handoffId: string | null
}

export type NativeChatSurfaceSlotAssignment = {
  slotId: string
  entry: ShownNativeChatSurfaceEntry
  /** Active handoff id kept until this slot leaves the handed-off tab. */
  handoffId: string | null
}

export type NativeChatSurfaceSlotState = {
  slots: readonly NativeChatSurfaceSlotAssignment[]
  nextHostNonce: number
}

export const EMPTY_NATIVE_CHAT_SURFACE_SLOT_STATE: NativeChatSurfaceSlotState = {
  slots: [],
  nextHostNonce: 1
}

export function sameShownNativeChatSurfaceEntries(
  a: readonly ShownNativeChatSurfaceEntry[],
  b: readonly ShownNativeChatSurfaceEntry[]
): boolean {
  return (
    a.length === b.length &&
    a.every((entry, index) => {
      const other = b[index]!
      return (
        entry.worktreeId === other.worktreeId &&
        entry.tab === other.tab &&
        entry.groupId === other.groupId &&
        entry.owner === other.owner &&
        entry.isActive === other.isActive &&
        entry.isFocusedGroup === other.isFocusedGroup &&
        entry.preparingHandoff === other.preparingHandoff &&
        entry.hasSplitGroups === other.hasSplitGroups &&
        entry.handoffId === other.handoffId
      )
    })
  )
}

type IndexedPreviousSlot = {
  index: number
  slot: NativeChatSurfaceSlotAssignment
}

type PreviousSlotBucket = {
  items: IndexedPreviousSlot[]
  head: number
}

const MULTIPLE_OWNERS = Symbol('multiple-owners')

function pushIndexedSlot(
  map: Map<string, PreviousSlotBucket>,
  key: string,
  item: IndexedPreviousSlot
): void {
  const existing = map.get(key)
  if (existing) {
    existing.items.push(item)
  } else {
    map.set(key, { items: [item], head: 0 })
  }
}

function takeNextUnclaimed(
  map: Map<string, PreviousSlotBucket>,
  key: string,
  claimedPrevIndexes: ReadonlySet<number>
): IndexedPreviousSlot | null {
  const bucket = map.get(key)
  if (!bucket) {
    return null
  }
  while (bucket.head < bucket.items.length) {
    const candidate = bucket.items[bucket.head++]!
    if (!claimedPrevIndexes.has(candidate.index)) {
      return candidate
    }
  }
  return null
}

function allocateSlotId(used: Set<string>, cursor: { nextSplitIndex: number }): string {
  if (!used.has('primary')) {
    used.add('primary')
    return 'primary'
  }
  while (used.has(`split-${cursor.nextSplitIndex}`)) {
    cursor.nextSplitIndex += 1
  }
  const id = `split-${cursor.nextSplitIndex}`
  cursor.nextSplitIndex += 1
  used.add(id)
  return id
}

/**
 * Assign visible structured chat panes to a minimal set of persistent window-level surface slots.
 * Ordinary switches (in-workspace or cross-workspace) reuse an existing slot without changing its React key.
 * Only pending-creation handoffs (until the slot leaves that tab) and same-tab host changes take a fresh key.
 */
export function assignNativeChatSurfaceSlots(
  previous: NativeChatSurfaceSlotState,
  entries: readonly ShownNativeChatSurfaceEntry[]
): NativeChatSurfaceSlotState {
  if (entries.length === 0) {
    return previous.slots.length === 0 ? previous : { ...previous, slots: [] }
  }

  // Single O(P) pass over previous.slots to index handoff, group-affinity, and owner lookups.
  const handoffByTabId = new Map<string, PreviousSlotBucket>()
  const nonHandoffByGroupId = new Map<string, PreviousSlotBucket>()
  const nonHandoffSlots: IndexedPreviousSlot[] = []
  const prevOwnerByTabId = new Map<string, string | typeof MULTIPLE_OWNERS>()
  const prevSlots = previous.slots
  for (let index = 0; index < prevSlots.length; index += 1) {
    const slot = prevSlots[index]!
    const indexed: IndexedPreviousSlot = { index, slot }
    const tabId = slot.entry.tab.id
    const seenOwner = prevOwnerByTabId.get(tabId)
    if (seenOwner === undefined) {
      prevOwnerByTabId.set(tabId, slot.entry.owner)
    } else if (seenOwner !== MULTIPLE_OWNERS && seenOwner !== slot.entry.owner) {
      prevOwnerByTabId.set(tabId, MULTIPLE_OWNERS)
    }
    if (slot.handoffId !== null) {
      pushIndexedSlot(handoffByTabId, tabId, indexed)
    } else {
      pushIndexedSlot(nonHandoffByGroupId, slot.entry.groupId, indexed)
      nonHandoffSlots.push(indexed)
    }
  }

  let nextHostNonce = previous.nextHostNonce
  const assigned = Array.from<NativeChatSurfaceSlotAssignment | undefined>({
    length: entries.length
  })
  let assignedCount = 0
  const claimedPrevIndexes = new Set<number>()
  const usedSlotIds = new Set<string>()

  // 1. Preserve handoff-keyed slots while the slot stays on the handed-off tab.
  const hasPrevHandoffs = handoffByTabId.size > 0
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!
    const prevHandoff = hasPrevHandoffs
      ? takeNextUnclaimed(handoffByTabId, entry.tab.id, claimedPrevIndexes)
      : null
    if (prevHandoff !== null) {
      const prev = prevHandoff.slot
      if (prev.entry.owner === entry.owner) {
        claimedPrevIndexes.add(prevHandoff.index)
        usedSlotIds.add(prev.slotId)
        assigned[i] = { slotId: prev.slotId, entry, handoffId: prev.handoffId }
        assignedCount += 1
        continue
      }
      // Same tab changed host: drop the handoff key and take a fresh instance below.
      claimedPrevIndexes.add(prevHandoff.index)
    }
  }
  // Created after every preserved key is known; a workspace handed off with split chats shares one id.
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!
    if (assigned[i] !== undefined || entry.handoffId === null) {
      continue
    }
    const sharedId = `handoff:${entry.handoffId}`
    const slotId = usedSlotIds.has(sharedId) ? `${sharedId}:${entry.tab.id}` : sharedId
    usedSlotIds.add(slotId)
    assigned[i] = { slotId, entry, handoffId: entry.handoffId }
    assignedCount += 1
  }

  // 2. Keep split-pane affinity by groupId so sibling splits never flicker or remount.
  if (assignedCount < entries.length && nonHandoffByGroupId.size > 0) {
    for (let i = 0; i < entries.length; i += 1) {
      if (assigned[i] !== undefined) {
        continue
      }
      const entry = entries[i]!
      const prevMatch = takeNextUnclaimed(nonHandoffByGroupId, entry.groupId, claimedPrevIndexes)
      if (prevMatch === null) {
        continue
      }
      const prev = prevMatch.slot
      claimedPrevIndexes.add(prevMatch.index)
      if (prev.entry.tab.id === entry.tab.id && prev.entry.owner !== entry.owner) {
        const slotId = `host-${nextHostNonce++}`
        usedSlotIds.add(slotId)
        assigned[i] = { slotId, entry, handoffId: null }
      } else {
        usedSlotIds.add(prev.slotId)
        assigned[i] = { slotId: prev.slotId, entry, handoffId: null }
      }
      assignedCount += 1
    }
  }

  // 3. Reuse unclaimed non-handoff slots for cross-workspace switches (including bot-to-bot).
  if (assignedCount < entries.length) {
    const freePrevSlots: NativeChatSurfaceSlotAssignment[] = []
    for (let i = 0; i < nonHandoffSlots.length; i += 1) {
      const candidate = nonHandoffSlots[i]!
      if (!claimedPrevIndexes.has(candidate.index)) {
        freePrevSlots.push(candidate.slot)
      }
    }
    // Singly-linked cursor avoids O(G) splice shifts while preserving exact free-list order.
    let freeHead = freePrevSlots.length > 0 ? 0 : -1
    const freeNext = new Int32Array(freePrevSlots.length)
    for (let i = 0; i < freePrevSlots.length; i += 1) {
      freeNext[i] = i + 1 < freePrevSlots.length ? i + 1 : -1
    }
    const splitCursor = { nextSplitIndex: 1 }

    for (let i = 0; i < entries.length; i += 1) {
      if (assigned[i] !== undefined) {
        continue
      }
      const entry = entries[i]!
      // Avoid reusing a slot whose previous occupant was the exact same tab on a different host.
      let prevNode = -1
      let currNode = freeHead
      while (currNode !== -1) {
        const slot = freePrevSlots[currNode]!
        if (!(slot.entry.tab.id === entry.tab.id && slot.entry.owner !== entry.owner)) {
          break
        }
        prevNode = currNode
        currNode = freeNext[currNode]!
      }
      if (currNode !== -1) {
        const reused = freePrevSlots[currNode]!
        if (prevNode === -1) {
          freeHead = freeNext[currNode]!
        } else {
          freeNext[prevNode] = freeNext[currNode]!
        }
        usedSlotIds.add(reused.slotId)
        assigned[i] = { slotId: reused.slotId, entry, handoffId: null }
        continue
      }
      const prevOwner = prevOwnerByTabId.get(entry.tab.id)
      const hadSameTabHostChange =
        prevOwner !== undefined && (prevOwner === MULTIPLE_OWNERS || prevOwner !== entry.owner)
      const slotId = hadSameTabHostChange
        ? `host-${nextHostNonce++}`
        : allocateSlotId(usedSlotIds, splitCursor)
      usedSlotIds.add(slotId)
      assigned[i] = { slotId, entry, handoffId: null }
    }
  }

  return {
    slots: assigned.filter((slot): slot is NativeChatSurfaceSlotAssignment => slot !== undefined),
    nextHostNonce
  }
}
