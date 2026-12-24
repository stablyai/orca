import {
  getStandardEmojiShortcodeEntries,
  type StandardEmojiShortcodeEntry
} from '../../../../../shared/text/emoji-shortcode-catalog'
import {
  isWorkspaceEmojiShortcodeDatasetLoaded,
  loadWorkspaceEmojiShortcodeDataset
} from './workspace-emoji-shortcode-dataset'

export type ActiveWorkspaceEmojiShortcode = {
  end: number
  query: string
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

// Shortcodes the user finished while the dataset was loading; any other literal shortcode stays text.
const typedBeforeLoad = new Set<string>()

const COMPLETE_SHORTCODES = /(^|\s):([a-z0-9_+-]{1,40}):/gi

/** Keys each shortcode in `value` by name and occurrence, so one repeated in a name is told apart. */
function shortcodeOccurrenceKeys(value: string): string[] {
  const counts = new Map<string, number>()
  return Array.from(value.matchAll(COMPLETE_SHORTCODES), ([, , name]) => {
    const shortcode = name.toLowerCase()
    const occurrence = counts.get(shortcode) ?? 0
    counts.set(shortcode, occurrence + 1)
    return `${shortcode}:${occurrence}`
  })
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

export function replaceCompletedWorkspaceEmojiShortcode(
  value: string,
  cursor: number | null
): WorkspaceEmojiReplacement | null {
  if (cursor === null || cursor < 0 || cursor > value.length) {
    return null
  }
  const match = value.slice(0, cursor).match(/(^|\s):([a-z0-9_+-]{1,40}):$/i)
  if (!match) {
    return null
  }
  if (!isWorkspaceEmojiShortcodeDatasetLoaded()) {
    const typed = shortcodeOccurrenceKeys(value.slice(0, cursor)).at(-1)
    if (typed) {
      typedBeforeLoad.add(typed)
    }
    return null
  }
  const suggestion = exactShortcodeIndex().get(match[2].toLowerCase())
  if (!suggestion) {
    return null
  }
  const start = cursor - match[2].length - 2
  return replaceWorkspaceEmojiRange(value, start, cursor, suggestion.emoji)
}

const SAVE_WAIT_MS = 3_000

/** Completes the shortcodes finished before the dataset loaded, wherever the caret is now. */
export function completeWorkspaceEmojiShortcodesTypedBeforeLoad(
  value: string,
  cursor: number | null = null
): WorkspaceEmojiReplacement | null {
  if (typedBeforeLoad.size === 0 || !isWorkspaceEmojiShortcodeDatasetLoaded()) {
    return null
  }
  let nextCursor = cursor ?? value.length
  let shift = 0
  let matchIndex = 0
  const occurrenceKeys = shortcodeOccurrenceKeys(value)
  const nextValue = value.replace(
    COMPLETE_SHORTCODES,
    (literal, lead: string, name: string, index: number) => {
      const emoji = typedBeforeLoad.has(occurrenceKeys[matchIndex++])
        ? exactShortcodeIndex().get(name.toLowerCase())?.emoji
        : undefined
      if (!emoji) {
        return literal
      }
      const start = index + lead.length + shift
      const end = index + literal.length + shift
      const delta = emoji.length - (end - start)
      if (nextCursor >= end) {
        nextCursor += delta
      } else if (nextCursor > start) {
        nextCursor = start + emoji.length
      }
      shift += delta
      return `${lead}${emoji}`
    }
  )
  return nextValue === value ? null : { value: nextValue, cursor: nextCursor }
}

/** True while saving `value` would keep a shortcode as text only because the dataset is still loading. */
export function isAwaitingWorkspaceEmojiShortcodes(value: string): boolean {
  return (
    !isWorkspaceEmojiShortcodeDatasetLoaded() &&
    shortcodeOccurrenceKeys(value).some((key) => typedBeforeLoad.has(key))
  )
}

/** Resolves when the dataset lands, its load fails, or a stalled load has held a save long enough. */
export async function waitForWorkspaceEmojiShortcodes(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const stalled = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SAVE_WAIT_MS)
  })
  await Promise.race([loadWorkspaceEmojiShortcodeDataset(), stalled])
  clearTimeout(timer)
}

/** The name to save: waits for a shortcode the user typed, unless its emoji would pass `maxLength`. */
export async function resolveAwaitedWorkspaceEmojiShortcodes(
  value: string,
  maxLength = Infinity
): Promise<string> {
  await waitForWorkspaceEmojiShortcodes()
  const completed = completeWorkspaceEmojiShortcodesTypedBeforeLoad(value)
  return completed && completed.value.length <= maxLength ? completed.value : value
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
