import {
  nativeChatSelectionText,
  selectionContentBelongsToRoot,
  shadowTreeSelection
} from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'

const TRANSCRIPT_SELECTOR = '[data-native-chat-scroll]'

export function readNativeChatTranscriptSelection(root: HTMLElement): string {
  return readSelectionWithin(root.querySelector(TRANSCRIPT_SELECTOR))
}

/** The selected text as shown; a surface without a transcript, such as an item page, reads from `root`. */
export function readNativeChatCopySelection(root: HTMLElement): string {
  return readSelectionWithin(root.querySelector(TRANSCRIPT_SELECTOR) ?? root)
}

function readSelectionWithin(container: Element | null): string {
  const selection = window.getSelection()
  const shadow = selection ? shadowTreeSelection(selection) : null
  if (shadow) {
    return container?.contains(shadow.host) ? selection!.toString() : ''
  }
  if (!selection || !container || !selectionContentBelongsToRoot(selection, container)) {
    return ''
  }
  return nativeChatSelectionText(selection, container)
}
