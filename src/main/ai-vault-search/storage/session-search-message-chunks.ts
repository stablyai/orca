import { codePointWidthAt } from '../../../shared/text/surrogate-safe-text-slice'
import type { TranscriptMessage } from '../../ai-vault/transcripts/session-transcript-consumers'
import { SESSION_SEARCH_QUERY_MAX_LENGTH } from '../query/session-search-engine-types'
import { cjkChunkBridge } from './session-search-cjk'

const CHUNK_TARGET_CHARS = 8000
// Canonical equivalents can use four UTF-16 units for one query unit.
const CJK_CHUNK_OVERLAP = 4 * SESSION_SEARCH_QUERY_MAX_LENGTH

// Folded diacritics remain inside tokens; see sqlite3Fts5UnicodeIsdiacritic in fts5_unicode2.c.
const FOLDED_DIACRITIC =
  /[\u0300-\u0304\u0306-\u030c\u030f\u0311\u031b\u0323-\u0328\u032d-\u032e\u0330-\u0331]/
const TOKEN_BOUNDARY = /[^\p{L}\p{N}\p{Co}_.\-/+\uD800-\uDFFF]/u

function lastTokenBoundaryEnd(text: string, floor: number, end: number): number {
  for (let at = end - 1; at >= floor; at--) {
    if (TOKEN_BOUNDARY.test(text[at]!) && !FOLDED_DIACRITIC.test(text[at]!)) {
      return at + 1
    }
  }
  return -1
}

/** Prefer token boundaries; phrases spanning separate FTS rows cannot match. */
function* textChunks(text: string): Generator<string> {
  if (text.length <= CHUNK_TARGET_CHARS) {
    yield text
    return
  }
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + CHUNK_TARGET_CHARS)
    let bridge: string | undefined
    if (end < text.length) {
      // Search only the latter half to avoid tiny chunks; hard-cut if no boundary exists there.
      const split = lastTokenBoundaryEnd(text, start + CHUNK_TARGET_CHARS / 2, end)
      if (split > start) {
        end = split
      } else {
        if (codePointWidthAt(text, end - 1) === 2) {
          end--
        }
        bridge = cjkChunkBridge(text, end, CJK_CHUNK_OVERLAP)
      }
    }
    yield text.slice(start, end)
    // A separate bridge preserves later primary cut points and their existing matches.
    if (bridge !== undefined) {
      yield bridge
    }
    start = end
  }
}

/** Chunk conversation text for FTS ranking; tool output is not indexed. */
export function* searchMessageRows(
  messages: Iterable<TranscriptMessage>
): Generator<TranscriptMessage> {
  for (const message of messages) {
    if (message.role === 'tool') {
      continue
    }
    for (const text of textChunks(message.text)) {
      yield { ...message, text }
    }
  }
}
