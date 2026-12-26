import { readNativeChatAnnotationAnchor } from '../annotations/native-chat-annotation-anchor'
import type { NativeChatAnnotationAnchor } from '@/store/native-chat/annotations/native-chat-annotations-store'
import type { RefObject } from 'react'
import { copySelectedTextFromUserInput } from '@/lib/clipboard/copy-selected-text-from-user-input'
import { useAppStore } from '../../../store/index'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import {
  formatNativeChatQuote,
  readNativeChatQuotableSelection
} from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
import { readNativeChatTranscriptSelection } from './native-chat-transcript-selection'
import { SelectionAddToChatPopover } from './SelectionAddToChatPopover'

function copyTranscriptSelectionOnSelect(root: HTMLElement): void {
  if (!useAppStore.getState().settings?.terminalClipboardOnSelect) {
    return
  }
  // Swallowed like the terminal's copy on select: a failed copy leaves the selection to retry.
  void copySelectedTextFromUserInput({
    text: readNativeChatTranscriptSelection(root),
    writeClipboardText: window.api.ui.writeClipboardText
  }).catch(() => {})
}

/** A box a selection is quoted into: chat's composer, or an item's comment box. */
export type NativeChatQuoteTarget = Pick<NativeChatComposerHandle, 'acceptsText' | 'appendText'>

/** The quote target of a box built on chat's composer. */
export function composerQuoteTarget(
  composer: RefObject<NativeChatComposerHandle | null>
): NativeChatQuoteTarget {
  return {
    acceptsText: () => composer.current?.acceptsText() === true,
    appendText: (text, options) => composer.current?.appendText(text, options)
  }
}

export function NativeChatSelectionQuote({
  rootRef,
  composerRef,
  onAnnotate,
  enabled
}: {
  rootRef: RefObject<HTMLElement | null>
  composerRef: RefObject<NativeChatQuoteTarget | null>
  onAnnotate?: (anchor: NativeChatAnnotationAnchor) => void
  enabled: boolean
}): React.JSX.Element {
  return (
    <SelectionAddToChatPopover
      rootRef={rootRef}
      enabled={enabled}
      annotationAction={
        onAnnotate
          ? (root, range) => {
              const anchor = readNativeChatAnnotationAnchor(root, range)
              return anchor ? () => onAnnotate(anchor) : undefined
            }
          : undefined
      }
      readQuotable={(root) => {
        const canAddToChat = composerRef.current?.acceptsText() === true
        const selection = canAddToChat || onAnnotate ? readNativeChatQuotableSelection(root) : null
        return selection ? { ...selection, canAddToChat } : null
      }}
      onSelectionSettled={copyTranscriptSelectionOnSelect}
      onAdd={(text) => composerRef.current?.appendText(formatNativeChatQuote(text))}
    />
  )
}
