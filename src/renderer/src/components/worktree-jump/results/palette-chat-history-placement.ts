import {
  bestPaletteQualityRank,
  shouldExtraSectionLeadPaletteSections
} from '@/lib/workspace/search/palette/cmd-j-section-leadership'
import { TYPED_QUERY_LEADING_PREVIEW } from '@/components/cmd-j/palette-section-render-cap'
import type { ExtraPaletteItem } from '../worktree-jump-palette-model'
import type { VisiblePaletteExtraSection } from './worktree-jump-palette-extra-list-entries'

/** Workspaces or tabs shown before "See more" when both match and chats need the room. */
const LEADING_PREVIEW_BESIDE_CHATS = 3
const CHATS_BESIDE_LIVE_RESULTS = 3
export const CHATS_ALONE = 6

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

/** Remembers one palette's last painted list, and whether an opening showed and used past chats. */
export function createChatHistoryPaint() {
  let last: PaintedChatHistory | null = null
  let shown = false
  let picked = false
  return {
    /** Null for any other search than the one painted. */
    read: (search: object): PaintedChatHistory | null => (last?.search === search ? last : null),
    record: (painted: PaintedChatHistory | null): void => {
      last = painted
      shown ||= !!painted && painted.slot.visible.length + painted.end.visible.length > 0
    },
    pick: (): void => {
      picked = true
    },
    /** What this opening did with past chats, null if it showed none; the next starts afresh. */
    takeUsage: (): { picked: boolean } | null => {
      const usage = shown ? { picked } : null
      shown = picked = false
      return usage
    }
  }
}
export type ChatHistoryPaint = ReturnType<typeof createChatHistoryPaint>

/** One search's matching chats; `items` lists the painted ones first, in their painted order. */
export type ChatHistoryResults = {
  /** Identifies what the reader is looking at. */
  search: object
  paint: ChatHistoryPaint
  items: ExtraPaletteItem[]
  /** Every match, including those past the end of `items`. */
  count: number
  expanded: number
}

/** Places new chats around what is painted, or freely when nothing is. */
export function placeChatHistory(
  { search, paint, items, count, expanded }: ChatHistoryResults,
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
  const held = items.filter((item) => inSlot.has(item.id) || atEnd.has(item.id))
  const cap =
    (live.sections > 0 || live.hasOtherMatches ? CHATS_BESIDE_LIVE_RESULTS : CHATS_ALONE) + expanded
  // Rows the reader asks for with "See more" open where they asked.
  const slotTakesMore =
    !painted ||
    (atEnd.size + painted.end.overflowCount === 0 &&
      (painted.slotMayGrow || expanded > painted.expanded))
  const slotKeepsHint = !slotTakesMore && painted.slot.overflowCount > 0
  const most = Math.max(cap, held.length)
  const visible = slotKeepsHint ? held : items.slice(0, count === cap + 1 ? count : most)
  const overflow = count - visible.length
  const hintInSlot = slotTakesMore || slotKeepsHint
  const slotRows = slotTakesMore ? visible : visible.filter((item) => inSlot.has(item.id))
  const qualityRank =
    painted?.qualityRank ?? bestPaletteQualityRank(visible.map((item) => item.result.qualityClass))
  const ranksFirst =
    live.sections > 0 &&
    shouldExtraSectionLeadPaletteSections({
      bestEntityQualityRank: live.bestQualityRank,
      bestExtraQualityRank: qualityRank,
      leadsOnTie: false
    })
  const leads = painted ? painted.slot.leads : ranksFirst
  const makesRoom = slotRows.length > 0 && live.sections > 1
  return {
    qualityRank,
    isAboveSections: leads || live.hasSectionBelow,
    hasExactName:
      painted?.hasExactName ?? visible.some((item) => (item.result.rank?.destination ?? 3) <= 1),
    slot: {
      source,
      visible: slotRows,
      overflowCount: hintInSlot ? overflow : 0,
      leads
    },
    end: {
      source,
      visible: slotTakesMore ? [] : visible.filter((item) => !inSlot.has(item.id)),
      overflowCount: hintInSlot ? 0 : overflow,
      leads: false,
      atListEnd: true
    },
    leadingPreview:
      painted?.leadingPreview ??
      (makesRoom ? LEADING_PREVIEW_BESIDE_CHATS : TYPED_QUERY_LEADING_PREVIEW)
  }
}
