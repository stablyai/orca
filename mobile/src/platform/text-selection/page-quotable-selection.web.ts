import { readNativeChatQuotableSelection } from '../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'

/** A reply passage is selected, so the selection tab shows (an old selection elsewhere does not count). */
export function pageHasQuotableSelection(): boolean {
  return readNativeChatQuotableSelection(document.body) !== null
}
