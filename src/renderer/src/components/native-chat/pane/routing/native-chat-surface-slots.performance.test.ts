// Perf contract (PR #52724): assignNativeChatSurfaceSlots must index previous slots once per call
// so previous-slot reads grow linearly O(G) with shown panes (G=10 vs G=1,000) instead of O(G^2),
// while preserving identical slot assignments across metadata, switch, handoff, and host changes.

import { describe, expect, it } from 'vitest'
import {
  assignNativeChatSurfaceSlots,
  EMPTY_NATIVE_CHAT_SURFACE_SLOT_STATE,
  type NativeChatSurfaceSlotAssignment,
  type ShownNativeChatSurfaceEntry,
  type StructuredAgentSessionTab
} from './native-chat-surface-slots'

function makeEntry(
  id: string,
  overrides: Partial<ShownNativeChatSurfaceEntry> & {
    label?: string
    worktreeId?: string
  } = {}
): ShownNativeChatSurfaceEntry {
  const worktreeId = overrides.worktreeId ?? `wt-${id}`
  const groupId = overrides.groupId ?? `group-${id}`
  const tab: StructuredAgentSessionTab = {
    id: `tab-${id}`,
    worktreeId,
    groupId,
    contentType: 'agent-session',
    entityId: `session-${id}`,
    agentSessionAgent: 'codex',
    label: overrides.label ?? `Chat ${id}`,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
  return {
    worktreeId,
    tab,
    groupId,
    owner: overrides.owner ?? 'local',
    isActive: overrides.isActive ?? true,
    isFocusedGroup: overrides.isFocusedGroup ?? false,
    preparingHandoff: overrides.preparingHandoff ?? false,
    hasSplitGroups: overrides.hasSplitGroups ?? true,
    handoffId: overrides.handoffId ?? null
  }
}

function countSlotReads(slots: readonly NativeChatSurfaceSlotAssignment[]): {
  slots: readonly NativeChatSurfaceSlotAssignment[]
  reads: () => number
} {
  let count = 0
  const proxy = new Proxy(slots, {
    get(target, prop) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        count += 1
        return target[Number(prop)]
      }
      if (prop === 'length') {
        return target.length
      }
      if (prop === Symbol.iterator) {
        return function* () {
          for (let index = 0; index < target.length; index += 1) {
            count += 1
            yield target[index]!
          }
        }
      }
      if (prop === 'findIndex') {
        return (
          predicate: (
            value: NativeChatSurfaceSlotAssignment,
            index: number,
            array: readonly NativeChatSurfaceSlotAssignment[]
          ) => unknown
        ) => {
          for (let index = 0; index < target.length; index += 1) {
            count += 1
            if (predicate(target[index]!, index, target)) {
              return index
            }
          }
          return -1
        }
      }
      if (prop === 'some') {
        return (
          predicate: (
            value: NativeChatSurfaceSlotAssignment,
            index: number,
            array: readonly NativeChatSurfaceSlotAssignment[]
          ) => unknown
        ) => {
          for (let index = 0; index < target.length; index += 1) {
            count += 1
            if (predicate(target[index]!, index, target)) {
              return true
            }
          }
          return false
        }
      }
      return undefined
    }
  })
  return { slots: proxy, reads: () => count }
}

describe('assignNativeChatSurfaceSlots perf contract', () => {
  it.each([10, 1000])(
    'preserves assignments with strictly linear (%i) previous-slot reads on metadata and focus updates',
    (paneCount) => {
      const initialEntries = Array.from({ length: paneCount }, (_, index) =>
        makeEntry(`pane-${index}`, { isFocusedGroup: index === 0 })
      )
      const initial = assignNativeChatSurfaceSlots(
        EMPTY_NATIVE_CHAT_SURFACE_SLOT_STATE,
        initialEntries
      )
      expect(initial.slots).toHaveLength(paneCount)
      expect(initial.slots[0]?.slotId).toBe('primary')
      expect(initial.slots[paneCount - 1]?.slotId).toBe(`split-${paneCount - 1}`)

      const updatedEntries = initialEntries.map((entry, index) =>
        index === 0
          ? makeEntry(`pane-${index}`, { label: 'Renamed chat', isFocusedGroup: false })
          : index === paneCount - 1
            ? makeEntry(`pane-${index}`, { isFocusedGroup: true })
            : entry
      )
      const tracked = countSlotReads(initial.slots)
      const next = assignNativeChatSurfaceSlots(
        { ...initial, slots: tracked.slots },
        updatedEntries
      )

      expect(tracked.reads()).toBe(paneCount)
      expect(next.slots.map((slot) => slot.slotId)).toEqual(
        initial.slots.map((slot) => slot.slotId)
      )
      expect(next.slots[0]?.entry.tab.label).toBe('Renamed chat')
      expect(next.slots[paneCount - 1]?.entry.isFocusedGroup).toBe(true)
    }
  )
})
