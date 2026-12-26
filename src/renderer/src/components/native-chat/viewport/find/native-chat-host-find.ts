import { createContext } from 'react'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-producer'
import { isSettledBackgroundTaskState } from '../../../../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import { isTerminalSubagentState } from '../../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import type {
  NativeChatFindInput,
  NativeChatFindResult
} from '../../../../../../shared/native-chat/find/native-chat-session-find'

/** A structured chat's whole stored history, searched on its host; absent where Find stays on screen. */
export type NativeChatHostFind = {
  search: (input: NativeChatFindInput, signal: AbortSignal) => Promise<NativeChatFindResult>
  /** Whether the host folds quote variants and ς; drawn highlights must fold as the host counts. */
  foldSearchVariants: boolean
  /** The rows the transcript draws now: the live tail, or an older window. */
  items: readonly AgentJournalRenderItem[]
  /** The live tail, whose settling messages refresh the count. */
  liveItems: readonly AgentJournalRenderItem[]
  /** Shows the page ending at this row in place of the live tail; false when it could not load. */
  openAt: (sequence: number, signal?: AbortSignal) => Promise<boolean>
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
  itemOf: ReadonlyMap<string, AgentJournalRenderItem>
): { from: number; to: number } | undefined {
  let range: { from: number; to: number } | undefined
  for (const element of root.querySelectorAll(`[${ENTRY_ATTRIBUTE}]`)) {
    const sequence = itemOf.get(element.getAttribute(ENTRY_ATTRIBUTE) ?? '')?.sequence
    if (sequence !== undefined) {
      range = {
        from: Math.min(range?.from ?? sequence, sequence),
        to: Math.max(range?.to ?? sequence, sequence)
      }
    }
  }
  return range
}

export function nativeChatFindIsSettled(item: AgentJournalRenderItem): boolean {
  const { body } = item
  return (
    body.kind === 'message' &&
    (body.role === 'user' || body.role === 'assistant') &&
    (body.state === undefined || body.state === 'completed') &&
    isRootAgentJournalItem(item) &&
    !body.blocks.some(
      (block) =>
        block.type === 'subagent' ||
        (block.type === 'subagent-group' &&
          block.agents.some((agent) => !isTerminalSubagentState(agent.state))) ||
        (block.type === 'background-task' && !isSettledBackgroundTaskState(block.state))
    )
  )
}

/** Changes only when a stored message settles: streaming words never ask the host again. */
export function nativeChatFindSettledKey(items: readonly AgentJournalRenderItem[]): string {
  let count = 0
  let last = ''
  for (const item of items) {
    if (nativeChatFindIsSettled(item)) {
      count++
      last = `${item.itemId}:${item.revision}`
    }
  }
  return `${count}:${last}`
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
  itemOf: ReadonlyMap<string, AgentJournalRenderItem>
): NativeChatFindMerge {
  const covered = new Map(result.covered.map((entry) => [entry.itemId, entry]))
  const merge: NativeChatFindMerge = { total: 0, positions: [], extrasAt: [] }
  const nth = new Map<string, number>()
  // Settledness scans message blocks, so compute it once per matched row.
  const settledOf = new Map<string, boolean>()
  let hostBefore = result.before
  for (const match of matches) {
    const itemId = nativeChatFindEntryOf(match)
    const entry = itemId === null ? undefined : covered.get(itemId)
    const item = itemId === null ? undefined : itemOf.get(itemId)
    let settled = false
    if (item !== undefined && itemId !== null) {
      const cached = settledOf.get(itemId)
      if (cached !== undefined) {
        settled = cached
      } else {
        settled = nativeChatFindIsSettled(item)
        settledOf.set(itemId, settled)
      }
    }
    if (entry && (item === undefined || settled)) {
      const occurrence = nth.get(entry.itemId) ?? 0
      nth.set(entry.itemId, occurrence + 1)
      hostBefore = entry.startIndex + entry.count
      // Place is fixed below, once every drawn-only match before it is known.
      merge.positions.push(occurrence < entry.count ? -2 - (entry.startIndex + occurrence) : -1)
    } else if (
      item !== undefined &&
      settled &&
      (!range || item.sequence < range.from || item.sequence > range.to)
    ) {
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
export function nativeChatFindPlaceOf(merge: NativeChatFindMerge, host: number): number {
  return host + countAtMost(merge.extrasAt, (at) => merge.extrasAt[at] <= host)
}

/** How many stored matches precede this place in the merged order. */
function nativeChatFindHostIndexAt(merge: NativeChatFindMerge, place: number): number {
  return place - countAtMost(merge.extrasAt, (at) => merge.extrasAt[at] + at < place)
}

/** Only stored matches have a stable number across virtual windows. */
export function nativeChatFindCounter(
  merge: NativeChatFindMerge,
  place: number,
  matchCount: number
) {
  if (place < 0) {
    return { activeIndex: -1, drawnOnly: matchCount === 0 && merge.total > 0, matchCount }
  }
  const hostIndex = nativeChatFindHostIndexAt(merge, place)
  const extra = place - hostIndex
  const drawnOnly = merge.extrasAt[extra] === hostIndex
  return { activeIndex: drawnOnly ? extra : hostIndex, drawnOnly, matchCount }
}

export function nativeChatFindStep(
  merge: NativeChatFindMerge,
  place: number,
  direction: 1 | -1
): { drawnIndex: number } | { hostIndex: number } | null {
  const { total, positions } = merge
  if (total === 0) {
    return null
  }
  const next = place < 0 ? (direction > 0 ? 0 : total - 1) : (place + direction + total) % total
  const drawnIndex = positions.indexOf(next)
  return drawnIndex === -1 ? { hostIndex: nativeChatFindHostIndexAt(merge, next) } : { drawnIndex }
}
