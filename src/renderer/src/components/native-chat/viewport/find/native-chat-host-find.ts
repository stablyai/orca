import type { FindFoldMode } from '#shared/locale-lowercase-index'
import { createContext } from 'react'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import { isSettledBackgroundTaskState } from '#shared/native-chat/input/task-lists/native-chat-background-task-row'
import type { StreamedReply } from '../../session/structured/read/streamed-reply-hold'
import { isTerminalSubagentState } from '#shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import type {
  NativeChatFindEntry,
  NativeChatFindHit,
  NativeChatFindInput,
  NativeChatFindResult
} from '#shared/native-chat/find/native-chat-session-find'

/** A structured chat's whole stored history, searched on its host; absent where Find stays on screen. */
export type NativeChatHostFind = {
  search: (input: NativeChatFindInput, signal: AbortSignal) => Promise<NativeChatFindResult>
  /** Drawn highlights must use the same folding as the host's occurrence counts. */
  foldSearchVariants: FindFoldMode
  localFallback: boolean
  setHostAvailable: (available: boolean, forQuery?: string) => void
  /** The rows the transcript draws now: the live tail, or an older window. */
  items: readonly AgentJournalRenderItem[]
  /** The live tail, whose settling messages refresh the count. */
  liveItems: readonly AgentJournalRenderItem[]
  /** Where reply text past `liveItems` is read; only an open Find bar follows it. */
  liveRead: StreamedReply['owner'] | null
  /** Last settled message in a detached page, where a match needs more context. */
  windowEnd?: string
  /** No page holds that message with its replies, so a match there is selected as drawn. */
  windowEndIsFixed?: boolean
  /** Shows a page around this hit in place of the live tail; false when it could not load. */
  openAt: (hit: NativeChatFindHit, signal?: AbortSignal) => Promise<boolean>
  /** Drops an older window, for a hit in the live tail. */
  returnToLive: () => void
}

export const NativeChatHostFindContext = createContext<NativeChatHostFind | null>(null)

const ENTRY_ATTRIBUTE = 'data-native-chat-find-entry'
const ENTRY_SELECTOR = `[${ENTRY_ATTRIBUTE}]`

// The host skips math, even when a typesetting error leaves the source visible.
function matchOwner(match: Range): Element | null {
  const start = match.startContainer
  const element = start instanceof Element ? start : start.parentElement
  return element?.closest(`${ENTRY_SELECTOR}, [data-math-source]`) ?? null
}

export function nativeChatFindEntryOf(match: Range): string | null {
  return matchOwner(match)?.getAttribute(ENTRY_ATTRIBUTE) ?? null
}

/** The drawn messages' sequences, first to last, which the host lists its rows between. */
export function nativeChatFindDrawnRange(
  root: ParentNode,
  itemOf: ReadonlyMap<string, AgentJournalRenderItem>
): { from: number; to: number } | undefined {
  let range: { from: number; to: number } | undefined
  for (const element of root.querySelectorAll(ENTRY_SELECTOR)) {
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
  itemOf: ReadonlyMap<string, AgentJournalRenderItem>,
  landed?: NativeChatFindEntry
): NativeChatFindMerge {
  const covered = new Map(result.covered.map((entry) => [entry.itemId, entry]))
  if (landed) {
    covered.set(landed.itemId, landed)
  }
  const positions: number[] = []
  const extras: number[] = []
  const nth = new Map<string, number>()
  // Settledness scans message blocks, so compute it once per matched row.
  const settledOf = new Map<string, boolean>()
  let hostBefore = landed ? 0 : result.before
  // Until the jump's window is counted, only place extras adjacent to a known message.
  let waitingFrom = landed ? 0 : -1
  for (const match of matches) {
    const owner = matchOwner(match)
    const itemId = owner?.getAttribute(ENTRY_ATTRIBUTE) ?? null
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
      if (waitingFrom !== -1) {
        for (let i = waitingFrom; i < positions.length; i++) {
          extras.push(i)
          positions[i] = entry.startIndex
        }
        waitingFrom = -1
      }
      const occurrence = nth.get(entry.itemId) ?? 0
      nth.set(entry.itemId, occurrence + 1)
      hostBefore = Math.max(hostBefore, entry.startIndex + entry.count)
      // Place is fixed below, once every drawn-only match before it is known.
      positions.push(occurrence < entry.count ? -2 - (entry.startIndex + occurrence) : -1)
    } else if (
      item !== undefined &&
      settled &&
      (!range || item.sequence < range.from || item.sequence > range.to)
    ) {
      // A stored row the last answer didn't list: counting it here too would count it twice.
      positions.push(-1)
      if (landed) {
        waitingFrom = positions.length
      }
    } else if (waitingFrom !== -1) {
      positions.push(-1)
    } else {
      const parentId = !itemId && owner?.closest(ENTRY_SELECTOR)?.getAttribute(ENTRY_ATTRIBUTE)
      const row = parentId && covered.get(parentId)
      let before = hostBefore
      if (row) {
        // Math follows the prose seen so far. Later extras follow even the row's folded hits.
        hostBefore = Math.max(hostBefore, row.startIndex + row.count)
        before = row.startIndex + Math.min(row.count, nth.get(row.itemId) ?? 0)
      }
      extras.push(positions.length)
      positions.push(before)
    }
  }

  // Merged mail draws newer messages first. Keep each extra at its own host offset.
  if (extras.some((index, i) => i > 0 && positions[index] < positions[extras[i - 1]])) {
    extras.sort((a, b) => positions[a] - positions[b])
  }
  const extrasAt = extras.map((index, rank) => {
    const before = positions[index]
    positions[index] = before + rank
    return before
  })
  const merge = { total: result.totalMatches + extrasAt.length, positions, extrasAt }
  merge.positions = positions.map((place) =>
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

/** Number of host matches strictly before this place, also the index of a host match here. */
export function nativeChatFindHostIndexAt(merge: NativeChatFindMerge, place: number): number {
  return place - countAtMost(merge.extrasAt, (at) => merge.extrasAt[at] + at < place)
}
