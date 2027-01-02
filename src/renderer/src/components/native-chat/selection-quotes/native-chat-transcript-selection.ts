import {
  nativeChatSelectionText,
  selectionContentBelongsToRoot,
  shadowTreeSelection
} from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
import { nativeChatRangeMarkdown } from './native-chat-selection-markdown'
import type { FlowContent } from './native-chat-selection-markdown-tree'

const TRANSCRIPT_SELECTOR = '[data-native-chat-scroll]'

export function readNativeChatTranscriptSelection(root: HTMLElement): string {
  const selection = window.getSelection()
  const transcript = root.querySelector(TRANSCRIPT_SELECTOR)
  const shadow = selection ? shadowTreeSelection(selection) : null
  if (shadow) {
    return transcript?.contains(shadow.host) ? selection!.toString() : ''
  }
  if (!selection || !transcript || !selectionContentBelongsToRoot(selection, transcript)) {
    return ''
  }
  return nativeChatSelectionText(selection, transcript)
}

/** The transcript selection as Markdown blocks; null for a diff card's rows or text that is not chat Markdown. */
export function readNativeChatTranscriptSelectionMarkdown(root: HTMLElement): FlowContent[] | null {
  const selection = window.getSelection()
  const transcript = root.querySelector(TRANSCRIPT_SELECTOR)
  if (!selection || !transcript || !selectionContentBelongsToRoot(selection, transcript)) {
    return null
  }
  return nativeChatRangeMarkdown(selection.getRangeAt(0), transcript)
}
