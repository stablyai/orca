import {
  hasNativeChatSelectionInRoot,
  nativeChatSelectionText,
  selectionContentBelongsToRoot,
  shadowTreeSelection
} from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'

const TRANSCRIPT_SELECTOR = '[data-native-chat-scroll]'

export function hasNativeChatTranscriptSelection(root: HTMLElement): boolean {
  const transcript = root.querySelector(TRANSCRIPT_SELECTOR)
  return transcript !== null && hasNativeChatSelectionInRoot(transcript, window.getSelection())
}

export function isRangeInsideNativeChatTranscript(root: HTMLElement, range: Range): boolean {
  const transcript = root.querySelector(TRANSCRIPT_SELECTOR)
  if (!transcript) {
    return false
  }
  return (
    nodeBelongsToTranscript(range.startContainer, transcript) &&
    nodeBelongsToTranscript(range.endContainer, transcript)
  )
}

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

function nodeBelongsToTranscript(node: Node, transcript: Element): boolean {
  const rootNode = node.getRootNode()
  if (rootNode instanceof ShadowRoot) {
    return transcript.contains(rootNode.host)
  }
  return transcript.contains(node)
}
