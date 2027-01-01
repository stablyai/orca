import {
  bestPaletteQualityRank,
  shouldExtraSectionLeadPaletteSections
} from '@/lib/workspace/search/palette/cmd-j-section-leadership'
import { TYPED_QUERY_LEADING_PREVIEW } from '@/components/cmd-j/palette-section-render-cap'
import type {
  ChatMessageSearchOutcome,
  OpenPerformanceCountInput
} from '#shared/telemetry/schemas/telemetry-open-performance-schemas'
import type { ExtraPaletteItem } from '../worktree-jump-palette-model'
import type { VisiblePaletteExtraSection } from './worktree-jump-palette-extra-list-entries'

/** Workspaces or tabs shown before "See more" when both match and chats need the room. */
const LEADING_PREVIEW_BESIDE_CHATS = 3
const CHATS_BESIDE_LIVE_RESULTS = 3
export const CHATS_ALONE = 6
/** Rows kept for chats found by their messages, so names never take them all. */
const MESSAGES_BESIDE_LIVE_RESULTS = 1
const MESSAGES_ALONE = 2

const source: VisiblePaletteExtraSection['source'] = {
  id: 'chat-history',
  sectionLabel: (t) => t('components.settings.workspaceCleanup.chatHistory.title', 'Chat history'),
  typedPlacement: 'after-tabs'
}
export const CHAT_HISTORY_SECTION_ID = source.id

/** One search's past chats: their own slot, and the list's end for names too late for it. */
export type ChatHistoryPlacement = {
  slot: VisiblePaletteExtraSection
  end: VisiblePaletteExtraSection
  /** Rows of the first live section before "See more". */
  leadingPreview: number
  /** How the first painted chats rank among the other sections. Later ones never move a section. */
  qualityRank: number
  hasExactName: boolean
  /** Workspaces, Open Tabs or Bots start below the slot, so late rows would push them down. */
  isAboveSections: boolean
}

/** What a search has painted, so later names never move the selected row or one above it. */
export type PaintedChatHistory = ChatHistoryPlacement & {
  search: object
  expanded: number
  /** A late row may join the slot without moving the selection or a section that starts below. */
  slotMayGrow: boolean
}

type ChatHistoryUsage = Omit<Extract<OpenPerformanceCountInput, { kind: 'chat_history' }>, 'kind'>

/** Remembers one palette's last painted list, and whether an opening showed and used past chats. */
export function createChatHistoryPaint() {
  let last: PaintedChatHistory | null = null
  let usage: ChatHistoryUsage = { shown: false, searches: {} }
  return {
    /** Null for any other search than the one painted. */
    read: (search: object): PaintedChatHistory | null => (last?.search === search ? last : null),
    record: (painted: PaintedChatHistory | null): void => {
      last = painted
      usage.shown ||= !!painted && painted.slot.visible.length + painted.end.visible.length > 0
    },
    pick: (by: 'name' | 'message'): void => {
      usage.picked = by
    },
    countSearch: (outcome: ChatMessageSearchOutcome, slow: boolean): void => {
      for (const key of slow ? [outcome, 'slow' as const] : [outcome]) {
        usage.searches[key] = (usage.searches[key] ?? 0) + 1
      }
    },
    /** What this opening did with past chats, null if nothing; the next starts afresh. */
    takeUsage: (): ChatHistoryUsage | null => {
      const last = usage
      usage = { shown: false, searches: {} }
      return last.shown || Object.keys(last.searches).length > 0 ? last : null
    }
  }
}
export type ChatHistoryPaint = ReturnType<typeof createChatHistoryPaint>

/** One search's matching chats: names in their order, then those found by their messages. */
export type ChatHistoryResults = {
  /** Identifies what the reader is looking at. */
  search: object
  paint: ChatHistoryPaint
  items: ExtraPaletteItem[]
  /** Every match, including those past the end of `items`. */
  count: number
  expanded: number
  /** Whether messages are searched too, and if rows are still kept for them. */
  messages: 'off' | 'waiting' | 'settled'
  hasMore: boolean
}

/** Places new chats around what is painted, or freely when nothing is. */
export function placeChatHistory(
  { search, paint, items, count, expanded, messages, hasMore }: ChatHistoryResults,
  /** How many of Workspaces and Open Tabs match, how well, and if a section follows chats that do not lead. */
  live: {
    sections: number
    hasOtherMatches: boolean
    bestQualityRank: number
    hasSectionBelow: boolean
  }
): ChatHistoryPlacement {
  const painted = paint.read(search)
  const inSlot = new Set(painted?.slot.visible.map((item) => item.id))
  const atEnd = new Set(painted?.end.visible.map((item) => item.id))
  const byId = new Map(items.map((item) => [item.id, item]))
  const held = [...inSlot, ...atEnd].flatMap((id) => byId.get(id) ?? [])
  const besideResults = live.sections > 0 || live.hasOtherMatches
  const cap = (besideResults ? CHATS_BESIDE_LIVE_RESULTS : CHATS_ALONE) + expanded
  const qualityRank =
    painted?.qualityRank ??
    bestPaletteQualityRank(items.slice(0, cap).map((item) => item.result.qualityClass))
  const ranksFirst =
    live.sections > 0 &&
    shouldExtraSectionLeadPaletteSections({
      bestEntityQualityRank: live.bestQualityRank,
      bestExtraQualityRank: qualityRank,
      leadsOnTie: false
    })
  const leads = painted ? painted.slot.leads : ranksFirst
  const isAboveSections = leads || live.hasSectionBelow
  const nothingAtEnd =
    !painted || (atEnd.size + painted.end.overflowCount === 0 && !painted.end.hasMore)
  const slotHasHint = !!painted && (painted.slot.overflowCount > 0 || !!painted.slot.hasMore)
  // Rows the reader asks for with "See more" open where they asked.
  const slotTakesMore =
    !painted ||
    (nothingAtEnd && painted.slotMayGrow) ||
    ((nothingAtEnd || slotHasHint) && expanded > painted.expanded)
  const slotKeepsHint = !slotTakesMore && slotHasHint
  const isNew = (item: ExtraPaletteItem): boolean => !inSlot.has(item.id) && !atEnd.has(item.id)
  const isMessage = (item: ExtraPaletteItem): boolean => item.chat?.excerpt !== undefined
  const found = items.filter((item) => isNew(item) && isMessage(item))
  const free = slotKeepsHint ? 0 : Math.max(0, cap - held.length)
  const reserve =
    (besideResults ? MESSAGES_BESIDE_LIVE_RESULTS : MESSAGES_ALONE) - held.filter(isMessage).length
  // Rows are kept only where a late match may still take them.
  const wanted =
    messages === 'waiting' && !isAboveSections ? reserve : Math.min(found.length, reserve)
  const reserved = Math.max(0, messages === 'off' ? 0 : wanted)
  const names = items
    .filter((item) => isNew(item) && !isMessage(item))
    .slice(0, Math.max(0, free - reserved))
  // Late matches in messages still show when names already took their rows.
  const most = [...held, ...names, ...found.slice(0, Math.max(free - names.length, reserved))]
  const isOneLeft = !slotKeepsHint && most.length <= cap && count === most.length + 1
  const visible = isOneLeft ? [...held, ...items.filter(isNew)] : most
  const overflow = count - visible.length
  const hintInSlot = slotTakesMore || slotKeepsHint
  const isAtEnd = ({ id }: ExtraPaletteItem): boolean =>
    atEnd.has(id) || (!slotTakesMore && !inSlot.has(id))
  const slotRows = visible.filter((item) => !isAtEnd(item))
  const makesRoom = (slotRows.length > 0 || messages !== 'off') && live.sections > 1
  return {
    qualityRank,
    isAboveSections,
    hasExactName:
      painted?.hasExactName ?? visible.some((item) => (item.result.rank?.destination ?? 3) <= 1),
    slot: {
      source,
      visible: slotRows,
      overflowCount: hintInSlot ? overflow : 0,
      hasMore: hintInSlot && hasMore,
      leads
    },
    end: {
      source,
      visible: visible.filter(isAtEnd),
      overflowCount: hintInSlot ? 0 : overflow,
      hasMore: !hintInSlot && hasMore,
      leads: false,
      atListEnd: true
    },
    leadingPreview:
      painted?.leadingPreview ??
      (makesRoom ? LEADING_PREVIEW_BESIDE_CHATS : TYPED_QUERY_LEADING_PREVIEW)
  }
}
