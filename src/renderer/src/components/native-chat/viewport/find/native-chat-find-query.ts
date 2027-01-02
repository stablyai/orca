import { createContext, useContext } from 'react'
import { dropPartialSearchPreviewGrapheme } from '#shared/file-search/search-match-line-parts'
import {
  buildLocaleLowercaseIndex,
  type FindFoldMode,
  foldSearchText
} from '#shared/locale-lowercase-index'
import {
  ellipsizeCodeUnits,
  sliceAtGraphemeCodeUnitLimit,
  sliceFromCodeUnitStart
} from '#shared/text/surrogate-safe-text-slice'

/** What the chat's Find bar searches for while it's open; '' when closed. Rows that keep text out of
 *  the DOM while folded read it to open on a match, so find can see and step to that text. */
export const NativeChatFindQueryContext = createContext('')
export const NativeChatCancelFindLanding = createContext<{
  cancel: () => void
  register: (cancel: () => void) => () => void
} | null>(null)
export const NativeChatFindFoldContext = createContext<FindFoldMode>('turkish-i')
export const NATIVE_CHAT_FIND_FOLD_ATTRIBUTE = 'data-native-chat-user-message-folded'
export const NATIVE_CHAT_BOT_FIND_UNFOLDED_ATTRIBUTE = 'data-native-chat-bot-find-unfolded'
export const NativeChatBotFindUnfoldedContext = createContext<boolean | undefined>(undefined)

export function useNativeChatFindQuery(): string {
  return useContext(NativeChatFindQueryContext)
}

/** Ignore a blank input without changing the literal spacing of a search. */
export function nativeChatFindQuery(query: string): string {
  return query.trim() ? query : ''
}

/** Case-insensitive, as the Find bar matches. */
export function nativeChatFindHits(text: string, query: string, mode: FindFoldMode): boolean {
  const search = nativeChatFindQuery(query)
  return search.length > 0 && foldSearchText(text, mode).includes(foldSearchText(search, mode))
}

const EXCERPT_CONTEXT = 120

/** The first match with a little text on each side, so a long text takes a few lines; null without one. */
export function nativeChatFindExcerpt(
  text: string,
  query: string,
  mode: FindFoldMode
): string | null {
  if (!nativeChatFindHits(text, query, mode)) {
    return null
  }
  const folded = buildLocaleLowercaseIndex(text, true, mode)
  const match = folded.text.indexOf(foldSearchText(query, mode))
  const at = folded.originalStartByNormalizedOffset?.[match] ?? match
  const start = Math.max(0, at - EXCERPT_CONTEXT)
  const cut = sliceFromCodeUnitStart(text, start)
  const whole = dropPartialSearchPreviewGrapheme(text, cut)
  // A grapheme can overlap the match; showing the match wins over a clean edge.
  const tail = whole.length < text.length - at ? cut : whole
  const limit = 2 * EXCERPT_CONTEXT + query.length
  const matchEnd = at - (text.length - tail.length) + query.length
  const head = sliceAtGraphemeCodeUnitLimit(tail, limit)
  const excerpt =
    head.length === tail.length || head.length < matchEnd
      ? ellipsizeCodeUnits(tail, limit)
      : `${head}…`
  return start > 0 ? `…${excerpt}` : excerpt
}
