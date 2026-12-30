import { createContext } from 'react'
import type { MobileNativeChatRowKeys } from '../projection/mobile-native-chat-row-keys'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { createListenerSet } from '../../../../../../src/shared/collections/listener-set'

// Hold below-reader growth during scrolling because corrective writes stop iOS flings; notify only growing rows.
export type MobileNativeChatGrowthHold = {
  held: () => boolean
  subscribe: (onChange: () => void) => () => void
}

type ChatRows = {
  rows: readonly NativeChatMessage[]
  rowKeys: MobileNativeChatRowKeys
}

export function resolveMobileNativeChatHeldRows(
  held: ChatRows | null,
  liveRows: readonly NativeChatMessage[],
  { keyOf, messages }: MobileNativeChatRowKeys,
  runs?: ReadonlyMap<number, readonly NativeChatMessage[]>
): { rows: readonly NativeChatMessage[]; heldFrom: number; heldAt: number } {
  const unheld = { rows: liveRows, heldFrom: Infinity, heldAt: 0 }
  if (!held?.rows.length) {
    return unheld
  }
  const heldRows = held.rows
  const headKey = keyOf(heldRows[0]!)
  const at = liveRows.findIndex((row) => keyOf(row) === headKey)
  if (at === -1) {
    // A replacement can rebuild every object. A trim still starts inside the old transcript.
    const firstId = messages[0]?.id
    if (!firstId || !held.rowKeys.messages.some((message, i) => i > 0 && message.id === firstId)) {
      return unheld
    }
  }
  if (at <= 0) {
    return { rows: heldRows, heldFrom: 0, heldAt: 0 }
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

export function resolveHeldRowDisclosure<Item, Result>(
  held: { resolveRow?: (index: number, item: Item) => Result } | null,
  resolveRow: ((index: number, item: Item) => Result) | undefined,
  heldFrom: number,
  heldAt: number
): ((index: number, item: Item) => Result | undefined) | undefined {
  if (!held) {
    return resolveRow
  }
  const heldResolveRow = held.resolveRow
  if (heldAt === 0 && (heldFrom === 0 || heldResolveRow === resolveRow)) {
    return heldResolveRow
  }
  if (!resolveRow && !heldResolveRow) {
    return undefined
  }
  return (i, item) => (i >= heldFrom ? heldResolveRow?.(i - heldAt, item) : resolveRow?.(i, item))
}

export function createMobileNativeChatGrowthHold(): MobileNativeChatGrowthHold & {
  set: (held: boolean) => void
} {
  let held = false
  const listeners = createListenerSet()
  return {
    held: () => held,
    subscribe: listeners.subscribe,
    set: (next) => {
      if (next !== held) {
        held = next
        listeners.notify()
      }
    }
  }
}

const NEVER_HELD: MobileNativeChatGrowthHold = { held: () => false, subscribe: () => () => {} }

export type MobileNativeChatHeldSnap<RenderItem, ResolveRow, Footer> = ChatRows & {
  footer: Footer
  renderItem: RenderItem
  resolveRow?: ResolveRow
  layoutKey: string
  turnEnds: number
}

export function sameMobileNativeChatHeldSnap<RenderItem, ResolveRow, Footer>(
  a: MobileNativeChatHeldSnap<RenderItem, ResolveRow, Footer>,
  b: MobileNativeChatHeldSnap<RenderItem, ResolveRow, Footer>
): boolean {
  return (
    a.rows === b.rows &&
    a.footer === b.footer &&
    a.renderItem === b.renderItem &&
    a.resolveRow === b.resolveRow &&
    a.layoutKey === b.layoutKey
  )
}

export type MobileNativeChatCommitStamp<Element, RenderItem = unknown> = {
  scope: string
  layoutKey: string
  rows: readonly NativeChatMessage[]
  first: number
  last: number
  bottomSpacerHeight: number
  footer: Element
  header: Element
  liveRender: RenderItem
  releaseTick: number
}

export function sameMobileNativeChatCommit<Element, RenderItem>(
  a: MobileNativeChatCommitStamp<Element, RenderItem> | null,
  b: MobileNativeChatCommitStamp<Element, RenderItem>
): boolean {
  return (
    a !== null &&
    a.scope === b.scope &&
    a.layoutKey === b.layoutKey &&
    a.rows === b.rows &&
    a.first === b.first &&
    a.last === b.last &&
    a.bottomSpacerHeight === b.bottomSpacerHeight &&
    a.footer === b.footer &&
    a.header === b.header &&
    a.liveRender === b.liveRender &&
    a.releaseTick === b.releaseTick
  )
}

export const MobileNativeChatGrowthHoldContext =
  createContext<MobileNativeChatGrowthHold>(NEVER_HELD)
