import { createContext } from 'react'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  NativeChatFindInput,
  NativeChatFindResult
} from '../../../../../../shared/native-chat/find/native-chat-session-find'

/** A structured chat's whole stored history, searched on its host; absent where Find stays on screen. */
export type NativeChatHostFind = {
  search: (input: NativeChatFindInput, signal: AbortSignal) => Promise<NativeChatFindResult>
  /** The rows the transcript draws now: the live tail, or an older window. */
  items: readonly AgentJournalRenderItem[]
  /** The live tail, whose settling messages refresh the count. */
  liveItems: readonly AgentJournalRenderItem[]
  /** Shows the page ending at this row in place of the live tail; false when it could not load. */
  openAt: (sequence: number) => Promise<boolean>
  /** Drops an older window, for a hit in the live tail. */
  returnToLive: () => void
}

export const NativeChatHostFindContext = createContext<NativeChatHostFind | null>(null)

const ENTRY_ATTRIBUTE = 'data-native-chat-find-entry'

/** The stored message whose drawn prose holds this match; null for tool, reasoning and live text. */
export function nativeChatFindEntryOf(match: Range): string | null {
  const start = match.startContainer
  return (
    (start instanceof Element ? start : start.parentElement)
      ?.closest(`[${ENTRY_ATTRIBUTE}]`)
      ?.getAttribute(ENTRY_ATTRIBUTE) ?? null
  )
}

/** The drawn messages' sequences, first to last, which the host lists its rows between. */
export function nativeChatFindDrawnRange(
  root: ParentNode,
  sequenceOf: ReadonlyMap<string, number>
): { from: number; to: number } | undefined {
  let range: { from: number; to: number } | undefined
  for (const element of root.querySelectorAll(`[${ENTRY_ATTRIBUTE}]`)) {
    const sequence = sequenceOf.get(element.getAttribute(ENTRY_ATTRIBUTE) ?? '')
    if (sequence !== undefined) {
      range = {
        from: Math.min(range?.from ?? sequence, sequence),
        to: Math.max(range?.to ?? sequence, sequence)
      }
    }
  }
  return range
}

/** Host matches and drawn-only matches (tool, reasoning, live text) in one order. */
export type NativeChatFindMerge = {
  total: number
  /** Each drawn match's place in the whole order; -1 where the host's answer can't place it yet. */
  positions: number[]
  /** How many host matches precede each drawn-only match, in order (never decreasing). */
  extrasAt: number[]
}

/** `range` is what `result` answered for; stored rows drawn outside it wait for the next answer. */
export function mergeNativeChatFindMatches(
  matches: readonly Range[],
  result: NativeChatFindResult,
  range: { from: number; to: number } | undefined,
  sequenceOf: ReadonlyMap<string, number>
): NativeChatFindMerge {
  const covered = new Map(result.covered.map((entry) => [entry.itemId, entry]))
  const merge: NativeChatFindMerge = { total: 0, positions: [], extrasAt: [] }
  const nth = new Map<string, number>()
  let hostBefore = result.before
  for (const match of matches) {
    const itemId = nativeChatFindEntryOf(match)
    const entry = itemId === null ? undefined : covered.get(itemId)
    const sequence = itemId === null ? undefined : sequenceOf.get(itemId)
    if (entry) {
      const occurrence = nth.get(entry.itemId) ?? 0
      nth.set(entry.itemId, occurrence + 1)
      hostBefore = entry.startIndex + entry.count
      // Place is fixed below, once every drawn-only match before it is known.
      merge.positions.push(occurrence < entry.count ? -2 - (entry.startIndex + occurrence) : -1)
    } else if (sequence !== undefined && (!range || sequence < range.from || sequence > range.to)) {
      // A stored row the last answer didn't list: counting it here too would count it twice.
      merge.positions.push(-1)
    } else {
      merge.positions.push(hostBefore + merge.extrasAt.length)
      merge.extrasAt.push(hostBefore)
    }
  }
  merge.total = result.totalMatches + merge.extrasAt.length
  merge.positions = merge.positions.map((place) =>
    place <= -2 ? nativeChatFindPlaceOf(merge, -2 - place) : place
  )
  return merge
}

/** How many of the sorted values are at most `limit`. */
function countAtMost(sorted: readonly number[], limit: (at: number) => boolean): number {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (limit(mid)) {
      low = mid + 1
    } else {
      high = mid
    }
  }
  return low
}

/** A host match's place in the merged order. */
function nativeChatFindPlaceOf(merge: NativeChatFindMerge, host: number): number {
  return host + countAtMost(merge.extrasAt, (at) => merge.extrasAt[at] <= host)
}

/** The host index at a merged place that no drawn match holds. */
export function nativeChatFindHostIndexAt(merge: NativeChatFindMerge, place: number): number {
  return place - countAtMost(merge.extrasAt, (at) => merge.extrasAt[at] + at < place)
}
