import {
  nativeChatSelectionText,
  selectionContentBelongsToRoot,
  shadowTreeSelection
} from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'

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
