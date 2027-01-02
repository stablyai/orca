import { withoutRecentChatsForTitle } from '#shared/agent-session/conversation-naming/recent-chats-title'
import { botGroupTurnWords } from '#shared/bots/groups/bot-group-turn-words'
import { ownRetainedString } from '../../../shared/text/own-retained-string'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import { withoutNativeChatVisualDirectiveLines } from '../../../shared/native-chat/visuals/native-chat-visual-directive'
import {
  NEXT_MESSAGE_OPENING,
  readAgentSessionContinuationSourceTitle
} from '#shared/agent-session/conversation-context/agent-session-continuation-source-title'
import {
  consumeContinuationContext,
  skipLineBreaks
} from '#shared/agent-session/view/messages/antigravity-orca-context-blocks'
import { isClaudeToolResultContent } from '../../../shared/agent-hook-listener/providers/claude/transcripts/claude-tool-content'
import { isWhitespaceCode } from '../../../shared/text/whitespace-code'
import { asPlainRecord } from '#shared/validation/plain-record'

const SESSION_TITLE_TEXT_LIMIT = 96
const SESSION_PREVIEW_TEXT_LIMIT = 220
const ELLIPSIS = '...'
const HIDDEN_BLOCK_CLOSE_SCAN_LIMIT = 256 * 1024
const HIDDEN_BLOCK_OPEN_TAG_SCAN_LIMIT = 512
const FIELD_BLANK_SCAN_LIMIT = 1024

const AGENTS_INSTRUCTIONS_PREFIX = '# AGENTS.md instructions'
const XML_INSTRUCTIONS_PREFIX = '<INSTRUCTIONS>'

const HIDDEN_TEXT_BLOCKS = [
  { name: 'system-reminder', closeTag: '</system-reminder>' },
  { name: 'codex_internal_context', closeTag: '</codex_internal_context>' },
  { name: 'goal_context', closeTag: '</goal_context>' },
  { name: 'current_datetime', closeTag: '</current_datetime>' }
] as const

// The Claude Code editor extension sends each as its own text block, ahead of the typed prompt.
const EDITOR_CONTEXT_BLOCKS = [
  { opening: '<ide_opened_file>The user opened ', closeTag: '</ide_opened_file>' },
  { opening: '<ide_selection>The user selected ', closeTag: '</ide_selection>' },
  { opening: '<terminal name="', closeTag: '</terminal>' },
  { opening: '<browser tabGroupId="', closeTag: '</browser>' },
  { opening: '<browser_instruction>', closeTag: '</browser_instruction>' }
] as const

type TextBuilder = {
  readonly limit: number
  text: string
  pendingSpace: boolean
  truncated: boolean
}

export function extractMessageText(value: unknown): string | null {
  const message = asPlainRecord(value)
  return message ? extractContentText(message.content) : null
}

export function extractContentText(value: unknown): string | null {
  return normalizeContentText(value, SESSION_TITLE_TEXT_LIMIT)
}

/** A bot's chat is sent its other chats' last replies, and a group its history, around the person's
 *  words. Kept here, those words of other chats would make this one answer a search for them. */
export function withoutOtherChats(prompt: string): string {
  return botGroupTurnWords(withoutListsOfOtherChats(prompt))
}

/** Other notes of Orca, such as a changed rule, can come before its lists. */
function withoutListsOfOtherChats(text: string): string {
  let kept = ''
  let rest = text
  for (;;) {
    const shorter = withoutRecentChatsForTitle(rest)
    if (shorter !== rest) {
      rest = shorter
      continue
    }
    const nextNote = rest.indexOf('\n\n[Orca: ')
    if (nextNote === -1) {
      return kept + rest
    }
    kept += rest.slice(0, nextNote + 2)
    rest = rest.slice(nextNote + 2)
  }
}

export function normalizeTitleText(value: string): string | null {
  return finalizeNormalizedText(normalizeStringText(value, SESSION_TITLE_TEXT_LIMIT))
}

/** A name the user typed (a rename), so harness markup in it is their text rather than a hidden block. */
export function normalizeExplicitTitleText(value: string): string | null {
  return finalizeNormalizedText(normalizeStringText(value, SESSION_TITLE_TEXT_LIMIT, false), false)
}

/** Remove assistant visual directives from each part before folding preview lines. */
export function extractPreviewContentText(value: unknown, role?: string): string | null {
  return normalizeContentText(value, SESSION_PREVIEW_TEXT_LIMIT, role === 'assistant')
}

export function normalizePreviewText(value: string, role?: string): string | null {
  return finalizeNormalizedText(
    normalizeStringText(previewSource(value, role === 'assistant'), SESSION_PREVIEW_TEXT_LIMIT)
  )
}

function previewSource(text: string, dropVisualLines: boolean): string {
  return dropVisualLines ? withoutNativeChatVisualDirectiveLines(text) : text
}

function normalizeContentText(
  value: unknown,
  limit: number,
  dropVisualLines = false
): string | null {
  if (typeof value === 'string') {
    return finalizeNormalizedText(normalizeStringText(previewSource(value, dropVisualLines), limit))
  }
  if (!Array.isArray(value)) {
    return null
  }

  const builder = createTextBuilder(limit)
  for (const item of value) {
    const text = contentItemText(item)
    if (text === null || isEditorContextBlock(text)) {
      continue
    }
    appendInterPartSpace(builder)
    appendNormalizedString(builder, titleSource(previewSource(text, dropVisualLines), limit))
    if (builder.truncated) {
      break
    }
  }

  return finalizeNormalizedText(builder)
}

function normalizeStringText(value: string, limit: number, dropHiddenBlocks = true): TextBuilder {
  const builder = createTextBuilder(limit)
  appendNormalizedString(builder, titleSource(value, limit, dropHiddenBlocks), dropHiddenBlocks)
  return builder
}

// Orca's own hand-off prompt says nothing about the work; the title it names does.
function titleSource(value: string, limit: number, automatic = true): string {
  if (limit !== SESSION_TITLE_TEXT_LIMIT) {
    return value
  }
  const prompt = automatic ? withoutRecentChatsForTitle(value, true) : value
  const title = readAgentSessionContinuationSourceTitle(prompt)
  if (title || !automatic || !prompt.startsWith(NEXT_MESSAGE_OPENING)) {
    return title ?? prompt
  }
  // A fork or rewind puts the catch-up before the request, in its own part for attachments.
  const prefix = prompt.slice(0, HIDDEN_BLOCK_CLOSE_SCAN_LIMIT)
  const end = consumeContinuationContext(prefix, 0, prefix.length)
  if (end === -1) {
    return prompt
  }
  const next = skipLineBreaks(prompt, end, prompt.length, 2)
  return next === end && end < prompt.length
    ? prompt
    : withoutRecentChatsForTitle(prompt.slice(next), true)
}

function createTextBuilder(limit: number): TextBuilder {
  return { limit, text: '', pendingSpace: false, truncated: false }
}

function contentItemText(item: unknown): string | null {
  if (typeof item === 'string') {
    return item
  }

  const record = asPlainRecord(item)
  // Tool output rides in user turns but is not the user's words, so it never titles a session.
  if (!record || isClaudeToolResultContent(record)) {
    return null
  }

  return nonBlankString(record.text) ?? nonBlankString(record.content)
}

// Whole blocks only, so a prompt that quotes one of these tags keeps its words.
export function isEditorContextBlock(text: string): boolean {
  if (text.length === 0 || text.charCodeAt(0) !== 60) {
    return false
  }
  for (let i = 0; i < EDITOR_CONTEXT_BLOCKS.length; i += 1) {
    const block = EDITOR_CONTEXT_BLOCKS[i]
    if (text.startsWith(block.opening)) {
      return text.trimEnd().endsWith(block.closeTag)
    }
  }
  return false
}

function nonBlankString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  return hasNonWhitespace(value, FIELD_BLANK_SCAN_LIMIT) ? value : null
}

function hasNonWhitespace(value: string, maxScanLength: number): boolean {
  const scanLimit = Math.min(value.length, maxScanLength)
  for (let index = 0; index < scanLimit; index += 1) {
    if (!isWhitespaceCode(value.charCodeAt(index))) {
      return true
    }
  }
  return value.length > scanLimit
}

function appendInterPartSpace(builder: TextBuilder): void {
  if (builder.text.length > 0) {
    builder.pendingSpace = true
  }
}

function appendNormalizedString(
  builder: TextBuilder,
  value: string,
  dropHiddenBlocks = true
): void {
  let index = 0
  while (index < value.length && !builder.truncated) {
    const hiddenBlockEnd = dropHiddenBlocks ? hiddenTextBlockEnd(value, index) : null
    if (hiddenBlockEnd !== null) {
      if (builder.text.length > 0) {
        builder.pendingSpace = true
      }
      index = hiddenBlockEnd
      continue
    }

    const code = value.charCodeAt(index)
    if (isWhitespaceCode(code)) {
      if (builder.text.length > 0) {
        builder.pendingSpace = true
      }
      do {
        index++
      } while (index < value.length && isWhitespaceCode(value.charCodeAt(index)))
      continue
    }

    if (builder.pendingSpace) {
      appendVisibleText(builder, ' ')
      builder.pendingSpace = false
      if (builder.truncated) {
        break
      }
    }

    // Take one normalized run, stopping at markup or whitespace that needs folding.
    const start = index
    index++
    const end = Math.min(value.length, start + builder.limit + 1 - builder.text.length)
    let afterSpace = false
    while (index < end) {
      const next = value.charCodeAt(index)
      if (next === 60 && dropHiddenBlocks && isWordCode(value.charCodeAt(index + 1))) {
        break
      }
      if (isWhitespaceCode(next) && (next !== 32 || afterSpace)) {
        break
      }
      afterSpace = next === 32
      index++
    }
    if (afterSpace) {
      // Leave a trailing space for the pending-space logic.
      index--
    }
    appendVisibleText(builder, ownRetainedString(value.slice(start, index)))
  }
}

function appendVisibleText(builder: TextBuilder, value: string): void {
  builder.text += value
  builder.truncated = builder.text.length > builder.limit
}

function hiddenTextBlockAt(
  value: string,
  index: number
): (typeof HIDDEN_TEXT_BLOCKS)[number] | null {
  if (value.charCodeAt(index) !== 60) {
    return null
  }
  const nameStart = index + 1
  for (let i = 0; i < HIDDEN_TEXT_BLOCKS.length; i += 1) {
    const block = HIDDEN_TEXT_BLOCKS[i]
    if (
      startsWithIgnoreCase(value, block.name, nameStart) &&
      isTagBoundary(value.charCodeAt(nameStart + block.name.length))
    ) {
      return block
    }
  }
  return null
}

function hiddenTextBlockEnd(value: string, index: number): number | null {
  const block = hiddenTextBlockAt(value, index)
  if (!block) {
    return null
  }

  const openEnd = tagEndIndex(value, index + 1 + block.name.length)
  if (openEnd === null) {
    // Suppress malformed hidden context rather than leaking it into titles or previews.
    return value.length
  }

  const closeStart = indexOfIgnoreCase(
    value,
    block.closeTag,
    openEnd + 1,
    openEnd + 1 + HIDDEN_BLOCK_CLOSE_SCAN_LIMIT
  )
  return closeStart === -1 ? value.length : closeStart + block.closeTag.length
}

function tagEndIndex(value: string, fromIndex: number): number | null {
  const scanEnd = Math.min(value.length, fromIndex + HIDDEN_BLOCK_OPEN_TAG_SCAN_LIMIT)
  for (let index = fromIndex; index < scanEnd; index += 1) {
    if (value.charCodeAt(index) === 62) {
      return index
    }
  }
  return null
}

function indexOfIgnoreCase(
  value: string,
  search: string,
  fromIndex: number,
  endIndex: number
): number {
  const lastStart = Math.min(value.length, endIndex, value.length - search.length + 1)
  if (fromIndex >= lastStart) {
    return -1
  }
  const firstCode = search.charCodeAt(0)
  // Jump directly with native indexOf when the leading character is case-invariant (e.g. '<' in closing tags).
  if (firstCode < 65 || (firstCode > 90 && firstCode < 97) || firstCode > 122) {
    const lead = search[0]
    let index = value.indexOf(lead, fromIndex)
    while (index !== -1 && index < lastStart) {
      if (startsWithIgnoreCase(value, search, index)) {
        return index
      }
      index = value.indexOf(lead, index + 1)
    }
    return -1
  }
  const firstLower = toLowerAscii(firstCode)
  for (let index = fromIndex; index < lastStart; index += 1) {
    if (
      toLowerAscii(value.charCodeAt(index)) === firstLower &&
      startsWithIgnoreCase(value, search, index)
    ) {
      return index
    }
  }
  return -1
}

function finalizeNormalizedText(builder: TextBuilder, suppressContextPrefix = true): string | null {
  if (!builder.text || (suppressContextPrefix && isSuppressedContextPrefix(builder.text))) {
    return null
  }
  return builder.truncated ? truncateWithEllipsis(builder.text, builder.limit) : builder.text
}

function isSuppressedContextPrefix(value: string, fromIndex = 0): boolean {
  return (
    (startsWithIgnoreCase(value, AGENTS_INSTRUCTIONS_PREFIX, fromIndex) &&
      isWordBoundary(value.charCodeAt(fromIndex + AGENTS_INSTRUCTIONS_PREFIX.length))) ||
    startsWithIgnoreCase(value, XML_INSTRUCTIONS_PREFIX, fromIndex)
  )
}

/** Context that opens at fromIndex and is never shown: AGENTS.md, <INSTRUCTIONS>, hidden blocks. */
export function isHiddenContextOpening(value: string, fromIndex: number): boolean {
  return isSuppressedContextPrefix(value, fromIndex) || hiddenTextBlockAt(value, fromIndex) !== null
}

function truncateWithEllipsis(value: string, limit: number): string {
  return `${sliceAtCodeUnitLimit(value, Math.max(0, limit - ELLIPSIS.length))}${ELLIPSIS}`
}

function startsWithIgnoreCase(value: string, search: string, fromIndex: number): boolean {
  if (fromIndex + search.length > value.length) {
    return false
  }
  for (let index = 0; index < search.length; index += 1) {
    if (
      toLowerAscii(value.charCodeAt(fromIndex + index)) !== toLowerAscii(search.charCodeAt(index))
    ) {
      return false
    }
  }
  return true
}

function toLowerAscii(code: number): number {
  return code >= 65 && code <= 90 ? code + 32 : code
}

function isTagBoundary(code: number): boolean {
  return Number.isNaN(code) || code === 62 || isWhitespaceCode(code)
}

function isWordBoundary(code: number): boolean {
  return Number.isNaN(code) || !isWordCode(code)
}

function isWordCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  )
}
