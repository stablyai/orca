import { createMarkdownFenceTracker } from '../../../../shared/markdown/markdown-fence-scanner'
import { asRecord } from '../../parsing/session-record-fields'
import { isHiddenContextOpening } from '../../parsing/session-scanner-text-normalization'

// Codex puts model context ahead of the typed request and marks the request with a heading line:
// "## My request:" (Desktop: attached files, Chrome tabs, page comments) or "## My request for
// Codex:" (IDE context; USER_MESSAGE_BEGIN in codex-rs/protocol/src/protocol.rs).
const IDE_MARKER = '## My request for Codex:'
const REQUEST_MARKERS = ['## My request:', IDE_MARKER]
const FIRST_NON_WHITESPACE = /\S/
const IDE_HEADING = /^# Context from my IDE setup:\r?\n/
const NON_BLANK_SUFFIX = /[^ \t]/g

type RequestFence = { open: number; close: number; firstIdeRequest: number }

function scanRequestMarkers(
  text: string,
  from: number,
  until: number,
  onFence?: (fence: RequestFence) => void
): number {
  const tracker = createMarkdownFenceTracker((content, start, end) => {
    NON_BLANK_SUFFIX.lastIndex = start
    return (NON_BLANK_SUFFIX.exec(content)?.index ?? content.length) >= end
  })
  let request = -1
  let fence: RequestFence | undefined
  let start = from
  while (start < until) {
    const newline = text.indexOf('\n', start)
    const end = newline === -1 ? text.length : newline
    const lineEnd = text[end - 1] === '\r' ? end - 1 : end
    if (tracker.consumeRange(text, start, lineEnd)) {
      if (!fence) {
        fence = { open: start, close: -1, firstIdeRequest: -1 }
      } else if (!tracker.insideFence) {
        fence.close = start
        onFence?.(fence)
        fence = undefined
      }
    } else if (newline !== -1 && text[start] === '#') {
      const marker = REQUEST_MARKERS.find(
        (value) => value.length === lineEnd - start && text.startsWith(value, start)
      )
      if (marker && !fence) {
        request = newline + 1
      } else if (marker === IDE_MARKER && fence && fence.firstIdeRequest === -1) {
        fence.firstIdeRequest = newline + 1
      }
    }
    start = end + 1
  }
  if (fence) {
    onFence?.(fence)
  }
  return request
}

function lastRequestStart(text: string, contextStart: number): number {
  const isIde = IDE_HEADING.test(text.slice(contextStart))
  const selections: RequestFence[] = []
  const firstLineEnd = text.indexOf('\n', contextStart)
  const outside = scanRequestMarkers(text, firstLineEnd + 1, text.length, (fence) => {
    if (isIde && fence.firstIdeRequest !== -1) {
      selections.push(fence)
    }
  })
  if (outside !== -1) {
    return outside
  }

  for (const [index, selection] of selections.entries()) {
    const from = selection.firstIdeRequest
    // Keep retries linear when several complete selections quote the IDE heading.
    const until = selections[index + 1]?.firstIdeRequest ?? text.length
    let truncated = selection.close === -1
    const body = scanRequestMarkers(text, from, until, (fence) => {
      // The selection's apparent closer may belong to a complete block in the typed request.
      if (fence.open <= selection.close && selection.close <= fence.close) {
        truncated = true
      }
    })
    if (truncated) {
      const last = until === text.length ? body : scanRequestMarkers(text, from, text.length)
      return last === -1 ? from : last
    }
  }
  return -1
}

/**
 * The trimmed request after the last request marker when context precedes it. Other text, and a
 * wrapper with an empty request (attachments only), is returned unchanged so the turn still shows.
 */
function codexUserRequestText(text: string): string {
  const contextStart = text.search(FIRST_NON_WHITESPACE)
  // The context opens with a heading ("# Chrome tabs:") or a tag ("<page-comment-context>").
  const opening = text[contextStart]
  // Codex never extracts a request from contextual messages such as AGENTS.md or internal context.
  if ((opening !== '#' && opening !== '<') || isHiddenContextOpening(text, contextStart)) {
    return text
  }
  if (!REQUEST_MARKERS.some((marker) => text.includes(`\n${marker}`, contextStart))) {
    return text
  }

  const requestStart = lastRequestStart(text, contextStart)
  return requestStart < 0 ? text : text.slice(requestStart).trim() || text
}

/**
 * Apply codexUserRequestText to a string or to the text of each content block. Content without a
 * wrapper is returned as the same value, so callers can tell nothing was unwrapped.
 */
export function codexUserRequestContent(content: unknown): unknown {
  if (typeof content === 'string') {
    return codexUserRequestText(content)
  }
  if (!Array.isArray(content)) {
    return content
  }
  let unwrapped = false
  const items = content.map((item) => {
    const record = asRecord(item)
    if (typeof record?.text !== 'string') {
      return item
    }
    const text = codexUserRequestText(record.text)
    if (text === record.text) {
      return item
    }
    unwrapped = true
    return { ...record, text }
  })
  return unwrapped ? items : content
}
