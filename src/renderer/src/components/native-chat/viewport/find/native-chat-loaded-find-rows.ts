import { automationRunInstructions } from '../../../../../../shared/automations/automation-run-message'
import { buildLocaleLowercaseIndex } from '../../../../../../shared/locale-lowercase-index'
import {
  NATIVE_CHAT_FIND_SEGMENT_BREAK,
  scanNativeChatFindMatches
} from '../../../../../../shared/native-chat/find/native-chat-find-match-count'
import { nativeChatFindText } from '../../../../../../shared/native-chat/find/native-chat-find-text'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { isTextSearchQueryTooLarge } from '../../../../../../shared/text-search/text-match-ranges'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { nativeChatRowCopyText } from '../../messages/actions/native-chat-message-copy-text'

export type NativeChatLoadedFindRow = { index: number; messageId: string; count: number }
export type FindLoadedRows = (query: string) => readonly NativeChatLoadedFindRow[] | undefined

const messageTextCache = new WeakMap<NativeChatMessage, string>()
const NO_HITS: readonly NativeChatLoadedFindRow[] = []

function caseFold(text: string): string {
  return buildLocaleLowercaseIndex(text, false).text
}

function searchableMarkdown(markdown: string): string {
  const text = markdown.trim()
  // A plain line draws as a single text node and needs no Markdown parse.
  return /^[\p{L}\p{N} ]*$/u.test(text) ? text : nativeChatFindText(markdown)
}

function loadedMessageText(message: NativeChatMessage): string {
  const cached = messageTextCache.get(message)
  if (cached !== undefined) {
    return cached
  }
  const copyText = message.drawnMarkdown ?? nativeChatRowCopyText(message)
  const run = message.automationRun
  const text = run
    ? [
        run.automation.name,
        searchableMarkdown(automationRunInstructions(copyText, run)),
        searchableMarkdown(run.event?.text ?? '')
      ].join(NATIVE_CHAT_FIND_SEGMENT_BREAK)
    : searchableMarkdown(copyText)
  const folded = caseFold(text)
  messageTextCache.set(message, folded)
  return folded
}

/** All loaded message prose, independent of the mounted window. Cache against the structural
 *  slots so streamed reply tokens only refresh DOM matches in the window. */
export function nativeChatLoadedFindRows(
  slots: readonly NativeChatTranscriptSlot[]
): FindLoadedRows {
  let rows: { index: number; messageId: string; texts: readonly string[] }[] | undefined
  let searched = ''
  let hits = NO_HITS
  return (query) => {
    if (!query || isTextSearchQueryTooLarge(query)) {
      return NO_HITS
    }
    if (query === searched) {
      return hits
    }
    const folded = caseFold(query)
    rows ??= slots.flatMap((slot, index) => {
      if (slot.kind !== 'message' || !slot.drawsMessage || slot.folded || slot.receipt) {
        return []
      }
      const texts = slot.needsYou
        ? slot.needsYou.map((ask) => caseFold(ask.question))
        : [slot.message, ...(slot.message.mergedEvents ?? [])].map(loadedMessageText)
      return [{ index, messageId: slot.message.id, texts }]
    })
    const next: NativeChatLoadedFindRow[] = []
    for (const { texts, index, messageId } of rows) {
      const count = texts.reduce(
        (total, text) => total + scanNativeChatFindMatches(text, folded).count,
        0
      )
      if (count > 0) {
        next.push({ index, messageId, count })
      }
    }
    searched = query
    hits = next
    return next
  }
}
