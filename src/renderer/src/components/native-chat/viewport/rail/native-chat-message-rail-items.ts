// Index loaded prompts by virtualizer slots; older outline prompts have no slot until paging loads them.

import {
  nativeChatTurnReplyPreviews,
  nativeChatUserMessagePreview
} from '../../../../../../shared/agent-session/view/messages/agent-session-conversation-outline'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'

/** The rail never draws more ticks than this; a longer thread is sampled, and past it with loaded rows, listed. */
export const NATIVE_CHAT_RAIL_MAX_TICKS = 20

/** Each tick's hit height: 4.5px padding either side of a 2px mark. */
export const NATIVE_CHAT_RAIL_TICK_PITCH_PX = 11
const NATIVE_CHAT_RAIL_MIN_TICKS = 3
/** The rail is centered in the list, so this share leaves room above and below it before the composer. */
const NATIVE_CHAT_RAIL_MAX_HEIGHT_SHARE = 0.7

/** Ticks that fit within 70% of the list pane's height, capped at the long-thread maximum. */
export function nativeChatRailTickCapacity(listHeight: number): number {
  const fit = Math.floor(
    (listHeight * NATIVE_CHAT_RAIL_MAX_HEIGHT_SHARE) / NATIVE_CHAT_RAIL_TICK_PITCH_PX
  )
  return Math.min(NATIVE_CHAT_RAIL_MAX_TICKS, Math.max(NATIVE_CHAT_RAIL_MIN_TICKS, fit))
}

export type NativeChatRailItem = {
  id: string
  /** Virtualizer slot index, or null for unloaded outline-only history. */
  slotIndex: number | null
  /** Preview prose, whitespace collapsed. Empty when the message is images only. */
  text: string
  hasImages: boolean
  /** When it was sent; null for unloaded outline history or a transcript without times. */
  timestamp: number | null
  /** The host's preview of the agent's reply, on an outline item only. */
  reply?: string
  /** On an outline item that did not open its turn: the message that did. */
  turnKey?: string
}

/** A user message older than the loaded window, oldest first. */
export type NativeChatRailOutlineEntry = {
  id: string
  text: string
  hasImages: boolean
  reply?: string
  turnKey?: string
}

/** Read turn rows before folding so hidden activity still supplies reply previews. */
export type NativeChatRailTurnRows = {
  messages: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
}

/** The previewed turn's rows, found on the rows as last saved: ids and turns don't move as text
 *  streams, so only the preview's text needs the newest rows. */
export type NativeChatRailPreviewTurn = {
  turnKey: string | undefined
  /** Every row of the turn, in order; another scope's note can sit between them. */
  rows: readonly number[]
  hostReply: string
}

export function nativeChatRailPreviewTurn(
  { messages, turnKeys }: NativeChatRailTurnRows,
  items: readonly NativeChatRailItem[],
  id: string
): NativeChatRailPreviewTurn {
  const row = messages.findIndex((message) => message.id === id)
  const item = items.find((candidate) => candidate.id === id)
  const turnKey = row === -1 ? (item?.turnKey ?? id) : turnKeys[row]
  const rows: number[] = []
  if (turnKey !== undefined) {
    turnKeys.forEach((key, index) => {
      if (key === turnKey) {
        rows.push(index)
      }
    })
  }
  return { turnKey, rows, hostReply: item?.reply ?? '' }
}

/** The turn's reply from the newest rows, read only within the turn. */
export function nativeChatRailTurnReply(
  rows: NativeChatRailTurnRows,
  turn: NativeChatRailPreviewTurn
): string {
  const { turnKey } = turn
  const loaded =
    turnKey === undefined || turn.rows.length === 0
      ? undefined
      : nativeChatTurnReplyPreviews(
          turn.rows.map((index) => rows.messages[index]!),
          turn.rows.map(() => turnKey),
          turnKey
        ).get(turnKey)
  return loaded ?? turn.hostReply
}

export function buildNativeChatRailItems(
  slots: readonly NativeChatTranscriptSlot[],
  previous: readonly NativeChatRailItem[] = []
): readonly NativeChatRailItem[] {
  const items: NativeChatRailItem[] = []
  for (const [slotIndex, slot] of slots.entries()) {
    if (slot.kind !== 'message') {
      continue
    }
    for (const message of slot.updates ?? [slot.message]) {
      // Exclude withdrawn sends.
      if (
        message.role !== 'user' ||
        message.orcaNotice !== undefined ||
        message.from !== undefined ||
        message.stoppedBeforeStart === true
      ) {
        continue
      }
      const run = message.automationRun
      // A run's tick names its automation, never the prompt as if the owner wrote it.
      const preview = run
        ? { text: run.automation.name, imageCount: 0 }
        : nativeChatUserMessagePreview(message)
      const hasImages = preview.imageCount > 0
      const prior = previous[items.length]
      items.push(
        prior?.id === message.id &&
          prior.slotIndex === slotIndex &&
          prior.text === preview.text &&
          prior.hasImages === hasImages &&
          prior.timestamp === message.timestamp
          ? prior
          : {
              id: message.id,
              slotIndex,
              text: preview.text,
              hasImages,
              timestamp: message.timestamp
            }
      )
    }
  }
  return items.length === previous.length && items.every((item, index) => item === previous[index])
    ? previous
    : items
}

/** Merge outline then loaded items, replacing outline copies with jump-capable slot identities. */
export function mergeNativeChatRailOutline(
  outline: readonly NativeChatRailOutlineEntry[] | null,
  loaded: readonly NativeChatRailItem[]
): readonly NativeChatRailItem[] {
  if (!outline || outline.length === 0) {
    return loaded
  }
  const loadedIds = new Set(loaded.map((item) => item.id))
  const unloaded: NativeChatRailItem[] = []
  for (const entry of outline) {
    if (!loadedIds.has(entry.id)) {
      unloaded.push({ ...entry, slotIndex: null, timestamp: null })
    }
  }
  return unloaded.length === 0 ? loaded : [...unloaded, ...loaded]
}

/** Sample evenly while keeping both ends, the active tick and every focused/previewed tick. */
export function selectNativeChatRailTicks({
  items,
  keepIds = [],
  maxTicks = NATIVE_CHAT_RAIL_MAX_TICKS
}: {
  items: readonly NativeChatRailItem[]
  keepIds?: readonly (string | null)[]
  maxTicks?: number
}): readonly NativeChatRailItem[] {
  if (items.length <= maxTicks) {
    return items
  }

  const maxIndex = items.length - 1
  const sampled = new Set<number>()
  for (let slot = 0; slot < maxTicks; slot += 1) {
    sampled.add(Math.round((slot * maxIndex) / (maxTicks - 1)))
  }

  const kept = new Set<number>([0, maxIndex])
  for (const id of keepIds) {
    const index = id === null ? -1 : items.findIndex((item) => item.id === id)
    if (index >= 0) {
      kept.add(index)
    }
  }
  for (const keep of kept) {
    if (sampled.has(keep)) {
      continue
    }
    sampled.add(keep)
    // Evict only unkept interior neighbors so sampling cannot imply a false thread start/end.
    let evict: number | null = null
    let evictDistance = Number.POSITIVE_INFINITY
    for (const index of sampled) {
      const distance = Math.abs(index - keep)
      if (!kept.has(index) && distance < evictDistance) {
        evict = index
        evictDistance = distance
      }
    }
    if (evict !== null) {
      sampled.delete(evict)
    }
  }

  const ordered: NativeChatRailItem[] = []
  for (const index of Array.from(sampled).sort((left, right) => left - right)) {
    const item = items[index]
    if (item) {
      ordered.push(item)
    }
  }
  return ordered
}
