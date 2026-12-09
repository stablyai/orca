import { createContext } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'

// Hold below-reader growth during scrolling because corrective writes stop iOS flings; notify only growing rows.
export type MobileNativeChatGrowthHold = {
  held: () => boolean
  subscribe: (onChange: () => void) => () => void
}

export function resolveMobileNativeChatHeldRows(
  heldRows: readonly NativeChatMessage[] | undefined,
  liveRows: readonly NativeChatMessage[],
  keyOf: (row: NativeChatMessage) => string,
  runs?: ReadonlyMap<number, readonly NativeChatMessage[]>
): { rows: readonly NativeChatMessage[]; heldFrom: number; heldAt: number } {
  const unheld = { rows: liveRows, heldFrom: Infinity, heldAt: 0 }
  const head = heldRows?.[0]
  const at = head ? liveRows.findIndex((row) => keyOf(row) === keyOf(head)) : -1
  if (!heldRows || at === -1) {
    return unheld
  }
  // A newly prepended run head owns its held members; draw those members live.
  let last: NativeChatMessage | undefined
  for (const [index, members] of runs ?? []) {
    if (index >= at) {
      break
    }
    last = members.at(-1)
  }
  const from = Math.max(at, last ? liveRows.indexOf(last, at) + 1 : 0)
  const kept = liveRows.slice(at, from).every((row, i) => {
    const was = heldRows[i]
    return was !== undefined && keyOf(was) === keyOf(row)
  })
  return kept
    ? {
        rows: [...liveRows.slice(0, from), ...heldRows.slice(from - at)],
        heldFrom: from,
        heldAt: at
      }
    : unheld
}

export function createMobileNativeChatGrowthHold(): MobileNativeChatGrowthHold & {
  set: (held: boolean) => void
} {
  let held = false
  const listeners = new Set<() => void>()
  return {
    held: () => held,
    subscribe: (onChange) => {
      listeners.add(onChange)
      return () => listeners.delete(onChange)
    },
    set: (next) => {
      if (next !== held) {
        held = next
        listeners.forEach((onChange) => onChange())
      }
    }
  }
}

const NEVER_HELD: MobileNativeChatGrowthHold = { held: () => false, subscribe: () => () => {} }

export const MobileNativeChatGrowthHoldContext =
  createContext<MobileNativeChatGrowthHold>(NEVER_HELD)
