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
  /** Each drawn match's place in the whole order; -1 past what the host counted in its row. */
  positions: number[]
  /** How many host matches precede each drawn-only match. */
  extrasAt: number[]
}

export function mergeNativeChatFindMatches(
  matches: readonly Range[],
  result: NativeChatFindResult
): NativeChatFindMerge {
  const covered = new Map(result.covered.map((entry) => [entry.itemId, entry]))
  const extrasAt: number[] = []
  const hostIndex: number[] = []
  const nth = new Map<string, number>()
  let hostBefore = result.before
  for (const match of matches) {
    const entry = covered.get(nativeChatFindEntryOf(match) ?? '')
    if (!entry) {
      extrasAt.push(hostBefore)
      hostIndex.push(-1)
      continue
    }
    const occurrence = nth.get(entry.itemId) ?? 0
    nth.set(entry.itemId, occurrence + 1)
    hostBefore = entry.startIndex + entry.count
    hostIndex.push(occurrence < entry.count ? entry.startIndex + occurrence : -2)
  }
  let extra = 0
  const merge: NativeChatFindMerge = {
    total: result.totalMatches + extrasAt.length,
    positions: [],
    extrasAt
  }
  for (const host of hostIndex) {
    merge.positions.push(
      host === -1 ? extrasAt[extra] + extra++ : host < 0 ? -1 : nativeChatFindPlaceOf(merge, host)
    )
  }
  return merge
}

/** A host match's place in the merged order. */
function nativeChatFindPlaceOf(merge: NativeChatFindMerge, host: number): number {
  return host + merge.extrasAt.filter((before) => before <= host).length
}

/** The host index at a merged place that no drawn match holds. */
export function nativeChatFindHostIndexAt(merge: NativeChatFindMerge, place: number): number {
  return place - merge.extrasAt.filter((before, at) => before + at < place).length
}
