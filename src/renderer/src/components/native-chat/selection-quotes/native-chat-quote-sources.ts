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

/** The quote with line ends unified and trailing whitespace dropped, as both sides read it. */
function quoteHash(text: string): string {
  const normalized = text
    .split(/\r\n|[\r\n\u2028\u2029]/)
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

/** The transcript message that holds the start of a selection, if any. */
export function quoteSourceMessageId(range: Range): string | null {
  const node = range.startContainer
  const element = node instanceof Element ? node : node.parentElement
  return (
    element
      ?.closest('[data-native-chat-message-id]')
      ?.getAttribute('data-native-chat-message-id') ?? null
  )
}

/** Remembers that "Add to chat" quoted `text` from the message `messageId`. */
export function rememberNativeChatQuoteSource(text: string, messageId: string | null): void {
  const hash = quoteHash(text)
  if (!hash || !messageId) {
    return
  }
  const entry: Entry = [hash, messageId]
  const entries = [...load().filter(([known]) => known !== hash), entry]
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(-LIMIT)))
  } catch {
    // Without storage the sent quote only offers no way back.
  }
}

/** `line` is where the quote starts in the message, which keeps it apart from a repeat of itself. */
export type NativeChatSentQuote = { line: number; messageId: string; firstLine: string }

const QUOTE_LINE = /^ {0,3}> ?/

/**
 * The quotes in a sent message whose source message is known, in order. A quote is a run of `>`
 * lines, as `formatNativeChatQuote` writes it.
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
  const flush = (): void => {
    const hash = block.length > 0 ? quoteHash(block.join('\n')) : ''
    const messageId = hash ? entries.find(([known]) => known === hash)?.[1] : undefined
    if (messageId) {
      quotes.push({
        line: start,
        messageId,
        firstLine: block.find((line) => line.trim())?.trim() ?? ''
      })
    }
    block = []
  }
  markdown.split(/\r?\n/).forEach((line, index) => {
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
