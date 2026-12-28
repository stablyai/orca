import {
  getStandardEmojiShortcodeEntries,
  type StandardEmojiShortcodeEntry
} from '../../../../../shared/text/emoji-shortcode-catalog'
import { isWorkspaceEmojiShortcodeDatasetLoaded } from './workspace-emoji-shortcode-dataset'

export type ActiveWorkspaceEmojiShortcode = {
  end: number
  query: string
  start: number
}

export type WorkspaceEmojiShortcodeRange = {
  end: number
  start: number
}

export type WorkspaceEmojiReplacement = {
  cursor: number
  value: string
}

// Build this lazy index only when a colon shortcode completes, like its shared catalog.
let exactShortcode: ReadonlyMap<string, StandardEmojiShortcodeEntry> | null = null

function exactShortcodeIndex(): ReadonlyMap<string, StandardEmojiShortcodeEntry> {
  exactShortcode ??= new Map(
    getStandardEmojiShortcodeEntries().map(({ emoji, shortcode }) => [
      shortcode,
      { emoji, shortcode }
    ])
  )
  return exactShortcode
}

// Lower tiers rank first, so `korea` surfaces `south_korea` above `dishwasher`-style incidental hits.
const MATCH_TIER = { exact: 0, prefix: 1, wordStart: 2, substring: 3 } as const

function matchTier(shortcode: string, query: string): number | null {
  const index = shortcode.indexOf(query)
  if (index === -1) {
    return null
  }
  if (index === 0) {
    return shortcode.length === query.length ? MATCH_TIER.exact : MATCH_TIER.prefix
  }
  return /[_-]/.test(shortcode[index - 1]) ? MATCH_TIER.wordStart : MATCH_TIER.substring
}

export function searchWorkspaceEmojiShortcodes(
  query: string,
  limit = 8
): StandardEmojiShortcodeEntry[] {
  const normalizedQuery = query.trim().toLowerCase()
  if (!normalizedQuery || limit <= 0 || !isWorkspaceEmojiShortcodeDatasetLoaded()) {
    return []
  }

  const matches = getStandardEmojiShortcodeEntries()
    .flatMap((entry) => {
      const tier = matchTier(entry.shortcode, normalizedQuery)
      return tier === null ? [] : [{ ...entry, tier }]
    })
    .sort(
      (left, right) =>
        left.tier - right.tier ||
        left.shortcode.length - right.shortcode.length ||
        left.shortcode.localeCompare(right.shortcode)
    )
  const seenEmoji = new Set<string>()
  const suggestions: StandardEmojiShortcodeEntry[] = []
  for (const { emoji, shortcode } of matches) {
    if (seenEmoji.has(emoji)) {
      continue
    }
    seenEmoji.add(emoji)
    suggestions.push({ emoji, shortcode })
    if (suggestions.length === limit) {
      break
    }
  }
  return suggestions
}

export function getActiveWorkspaceEmojiShortcode(
  value: string,
  cursor: number | null
): ActiveWorkspaceEmojiShortcode | null {
  if (cursor === null || cursor < 0 || cursor > value.length) {
    return null
  }
  const match = value.slice(0, cursor).match(/(^|\s):([a-z0-9_+-]{1,40})$/i)
  if (!match) {
    return null
  }
  return {
    start: cursor - match[2].length - 1,
    end: cursor,
    query: match[2].toLowerCase()
  }
}

/** The shortcode, colons included, that ends at the caret. */
export function completedWorkspaceEmojiShortcodeAt(
  value: string,
  cursor: number | null
): WorkspaceEmojiShortcodeRange | null {
  if (cursor === null || cursor < 0 || cursor > value.length) {
    return null
  }
  const match = value.slice(0, cursor).match(/(^|\s):([a-z0-9_+-]{1,40}):$/i)
  return match ? { start: cursor - match[2].length - 2, end: cursor } : null
}

export function replaceCompletedWorkspaceEmojiShortcode(
  value: string,
  cursor: number | null
): WorkspaceEmojiReplacement | null {
  const completed = completedWorkspaceEmojiShortcodeAt(value, cursor)
  return completed && replaceWorkspaceEmojiShortcodes(value, [completed], cursor)
}

/** Replaces the shortcodes at `ranges`, in order, keeping the caret beside the same text. */
export function replaceWorkspaceEmojiShortcodes(
  value: string,
  ranges: readonly WorkspaceEmojiShortcodeRange[],
  cursor: number | null = null
): WorkspaceEmojiReplacement | null {
  if (ranges.length === 0 || !isWorkspaceEmojiShortcodeDatasetLoaded()) {
    return null
  }
  let nextValue = value
  let nextCursor = cursor ?? value.length
  let shift = 0
  for (const range of ranges) {
    const shortcode = value.slice(range.start + 1, range.end - 1).toLowerCase()
    const emoji = exactShortcodeIndex().get(shortcode)?.emoji
    if (!emoji) {
      continue
    }
    const start = range.start + shift
    const end = range.end + shift
    const delta = emoji.length - (end - start)
    if (nextCursor >= end) {
      nextCursor += delta
    } else if (nextCursor > start) {
      nextCursor = start + emoji.length
    }
    nextValue = `${nextValue.slice(0, start)}${emoji}${nextValue.slice(end)}`
    shift += delta
  }
  return nextValue === value ? null : { value: nextValue, cursor: nextCursor }
}

export function applyWorkspaceEmojiSuggestion(
  value: string,
  active: ActiveWorkspaceEmojiShortcode,
  suggestion: StandardEmojiShortcodeEntry
): WorkspaceEmojiReplacement {
  return replaceWorkspaceEmojiRange(value, active.start, active.end, suggestion.emoji, true)
}

function replaceWorkspaceEmojiRange(
  value: string,
  start: number,
  end: number,
  emoji: string,
  addTrailingSpace = false
): WorkspaceEmojiReplacement {
  const hasFollowingWhitespace = /\s/.test(value[end] ?? '')
  const trailingSpace = addTrailingSpace && !hasFollowingWhitespace ? ' ' : ''
  return {
    value: `${value.slice(0, start)}${emoji}${trailingSpace}${value.slice(end)}`,
    cursor: start + emoji.length + (addTrailingSpace ? 1 : 0)
  }
}

/** Insert a picked emoji at the selection, padding with spaces so it never fuses with adjacent text. */
export function insertWorkspaceEmojiAtSelection(
  value: string,
  start: number,
  end: number,
  emoji: string
): WorkspaceEmojiReplacement {
  const safeStart = Math.max(0, Math.min(start, value.length))
  const safeEnd = Math.max(safeStart, Math.min(end, value.length))
  const before = value.slice(0, safeStart)
  const after = value.slice(safeEnd)
  const leadingSpace = before && !/\s$/.test(before) ? ' ' : ''
  const trailingSpace = after && /^\s/.test(after) ? '' : ' '
  const inserted = `${leadingSpace}${emoji}${trailingSpace}`
  return {
    value: `${before}${inserted}${after}`,
    cursor: before.length + inserted.length
  }
}
