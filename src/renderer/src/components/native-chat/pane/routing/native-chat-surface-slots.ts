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

function allocateSlotId(used: Set<string>): string {
  if (!used.has('primary')) {
    used.add('primary')
    return 'primary'
  }
  let index = 1
  while (used.has(`split-${index}`)) {
    index += 1
  }
  const id = `split-${index}`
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

  let nextHostNonce = previous.nextHostNonce
  const assigned = Array.from<NativeChatSurfaceSlotAssignment | undefined>({
    length: entries.length
  })
  const claimedPrevIndexes = new Set<number>()
  const usedSlotIds = new Set<string>()

  // 1. Preserve or create handoff-keyed slots while the slot stays on the handed-off tab.
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!
    const prevHandoffIndex = previous.slots.findIndex(
      (slot, index) =>
        !claimedPrevIndexes.has(index) &&
        slot.handoffId !== null &&
        slot.entry.tab.id === entry.tab.id
    )
    if (prevHandoffIndex !== -1) {
      const prev = previous.slots[prevHandoffIndex]!
      if (prev.entry.owner === entry.owner) {
        claimedPrevIndexes.add(prevHandoffIndex)
        usedSlotIds.add(prev.slotId)
        assigned[i] = { slotId: prev.slotId, entry, handoffId: prev.handoffId }
        continue
      }
      // Same tab changed host: drop the handoff key and take a fresh instance below.
      claimedPrevIndexes.add(prevHandoffIndex)
    }
    if (entry.handoffId !== null) {
      const slotId = `handoff:${entry.handoffId}`
      usedSlotIds.add(slotId)
      assigned[i] = { slotId, entry, handoffId: entry.handoffId }
    }
  }

  // 2. Keep split-pane affinity by groupId so sibling splits never flicker or remount.
  for (let i = 0; i < entries.length; i += 1) {
    if (assigned[i] !== undefined) {
      continue
    }
    const entry = entries[i]!
    const prevIndex = previous.slots.findIndex(
      (slot, index) =>
        !claimedPrevIndexes.has(index) &&
        slot.handoffId === null &&
        slot.entry.groupId === entry.groupId
    )
    if (prevIndex === -1) {
      continue
    }
    const prev = previous.slots[prevIndex]!
    claimedPrevIndexes.add(prevIndex)
    if (prev.entry.tab.id === entry.tab.id && prev.entry.owner !== entry.owner) {
      const slotId = `host-${nextHostNonce++}`
      usedSlotIds.add(slotId)
      assigned[i] = { slotId, entry, handoffId: null }
    } else {
      usedSlotIds.add(prev.slotId)
      assigned[i] = { slotId: prev.slotId, entry, handoffId: null }
    }
  }

  // 3. Reuse unclaimed non-handoff slots for cross-workspace switches (including bot-to-bot).
  const freePrevSlots: NativeChatSurfaceSlotAssignment[] = []
  for (let index = 0; index < previous.slots.length; index += 1) {
    if (!claimedPrevIndexes.has(index) && previous.slots[index]!.handoffId === null) {
      freePrevSlots.push(previous.slots[index]!)
    }
  }

  for (let i = 0; i < entries.length; i += 1) {
    if (assigned[i] !== undefined) {
      continue
    }
    const entry = entries[i]!
    // Avoid reusing a slot whose previous occupant was the exact same tab on a different host.
    const freeIndex = freePrevSlots.findIndex(
      (slot) => !(slot.entry.tab.id === entry.tab.id && slot.entry.owner !== entry.owner)
    )
    if (freeIndex !== -1) {
      const reused = freePrevSlots.splice(freeIndex, 1)[0]!
      usedSlotIds.add(reused.slotId)
      assigned[i] = { slotId: reused.slotId, entry, handoffId: null }
      continue
    }
    const hadSameTabHostChange = previous.slots.some(
      (slot) => slot.entry.tab.id === entry.tab.id && slot.entry.owner !== entry.owner
    )
    const slotId = hadSameTabHostChange ? `host-${nextHostNonce++}` : allocateSlotId(usedSlotIds)
    usedSlotIds.add(slotId)
    assigned[i] = { slotId, entry, handoffId: null }
  }

  return {
    slots: assigned.filter((slot): slot is NativeChatSurfaceSlotAssignment => slot !== undefined),
    nextHostNonce
  }
}
