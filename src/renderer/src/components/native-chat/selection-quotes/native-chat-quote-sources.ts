import { stripHiddenPromptCharacters } from '../../../../../shared/text/prompt-hidden-characters'
import {
  isLaunchPromptMessageId,
  isPendingMessageId
} from '../../../../../shared/native-chat/transcript/pending-sends/native-chat-pending-sends'

// Which chat message an "Add to chat" quote came from, so the sent quote can show it again. The
// app's windows share this list and it outlives a restart. It holds a short hash of each quote, not
// its text, and the agent never gets it.
const STORAGE_KEY = 'orca.nativeChat.quoteSources'
const LIMIT = 200

type Entry = [quoteHash: string, messageId: string]

/** FNV-1a over UTF-16 code units, with the length: short, and the same in each window. */
function textHash(text: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193)
  }
  return `${(hash >>> 0).toString(36)}:${text.length}`
}

/**
 * The quote as the composer keeps it (hidden characters stripped), with line ends unified and
 * trailing whitespace dropped, so both sides read the same text.
 */
function quoteHash(text: string): string {
  const normalized = stripHiddenPromptCharacters(text)
    .text.split(/\r\n|[\r\n\u2028\u2029]/)
    .map((line) => line.trimEnd())
    .join('\n')
    .trim()
  return normalized ? textHash(normalized) : ''
}

// Read on each use: another window can write between two calls.
function load(): Entry[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(parsed)
      ? parsed.filter(
          (entry): entry is Entry =>
            Array.isArray(entry) &&
            entry.length === 2 &&
            typeof entry[0] === 'string' &&
            typeof entry[1] === 'string'
        )
      : []
  } catch {
    return []
  }
}

/** The transcript message that holds the start of a selection, if any, across a card's shadow root. */
export function quoteSourceMessageId(range: Range): string | null {
  const node = range.startContainer
  let element: Element | null = node instanceof Element ? node : node.parentElement
  while (element) {
    const row = element.closest('[data-native-chat-message-id]')
    if (row) {
      return row.getAttribute('data-native-chat-message-id')
    }
    const root = element.getRootNode()
    element = root instanceof ShadowRoot ? root.host : null
  }
  return null
}

/**
 * Remembers that "Add to chat" quoted `text` from the message `messageId`. A quote with no lasting
 * source (none, or a send still in flight) changes nothing: other quotes of the same text keep theirs.
 */
export function rememberNativeChatQuoteSource(text: string, messageId: string | null): void {
  const hash = quoteHash(text)
  if (!hash || !messageId || isPendingMessageId(messageId) || isLaunchPromptMessageId(messageId)) {
    return
  }
  // The same text quoted from another message, maybe in another chat, keeps its own entry.
  const kept = load().filter(([entryHash, id]) => entryHash !== hash || id !== messageId)
  const entries: Entry[] = [...kept, [hash, messageId]]
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(-LIMIT)))
  } catch {
    // Without storage the sent quote only offers no way back.
  }
}

/**
 * `line` is where the quote starts in the message, which keeps it apart from a repeat of itself.
 * `messageIds` are its possible sources, newest first: the chat shows the first it holds.
 */
export type NativeChatSentQuote = { line: number; messageIds: string[]; firstLine: string }

const QUOTE_LINE = /^ {0,3}> ?/
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/

/**
 * The quotes in a sent message whose source is known, in order. A quote is a run of `>` lines
 * outside code fences, as `formatNativeChatQuote` writes it.
 */
export function nativeChatSentQuotes(markdown: string): NativeChatSentQuote[] {
  // Most messages hold no quote: skip them before reading storage.
  if (!/^ {0,3}>/m.test(markdown)) {
    return []
  }
  const entries = load()
  const quotes: NativeChatSentQuote[] = []
  let block: string[] = []
  let start = 0
  let fence: string | null = null
  const flush = (): void => {
    const hash = block.length > 0 ? quoteHash(block.join('\n')) : ''
    const messageIds = hash
      ? entries.filter(([entryHash]) => entryHash === hash).map(([, id]) => id)
      : []
    if (messageIds.length > 0) {
      quotes.push({
        line: start,
        messageIds: messageIds.toReversed(),
        firstLine: block.find((line) => line.trim())?.trim() ?? ''
      })
    }
    block = []
  }
  markdown.split(/\r?\n/).forEach((line, index) => {
    const match = FENCE.exec(line)
    const marker = match?.[1]
    if (fence !== null || marker) {
      flush()
      // A fence closes with the same character, at least as long as it opened, and nothing after it.
      if (fence === null) {
        fence = marker ?? null
      } else if (
        marker &&
        marker[0] === fence[0] &&
        marker.length >= fence.length &&
        !match?.[2]?.trim()
      ) {
        fence = null
      }
      return
    }
    if (!QUOTE_LINE.test(line)) {
      flush()
      return
    }
    if (block.length === 0) {
      start = index
    }
    block.push(line.replace(QUOTE_LINE, ''))
  })
  flush()
  return quotes
}
