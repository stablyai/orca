import type { RefObject } from 'react'
import { PanelRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '../../../store/index'
import type { NativeChatComposerHandle } from '../composer/native-chat-composer-types'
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
  const text = readNativeChatTranscriptSelection(root)
  if (text) {
    // Swallowed like the terminal's copy on select: a failed copy leaves the selection to retry.
    void window.api.ui.writeClipboardText(text).catch(() => {})
  }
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
  enabled,
  onQuoteToSidePanel
}: {
  rootRef: RefObject<HTMLElement | null>
  composerRef: RefObject<NativeChatQuoteTarget | null>
  enabled: boolean
  onQuoteToSidePanel?: (text: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <SelectionAddToChatPopover
      rootRef={rootRef}
      enabled={enabled}
      readQuotable={(root) =>
        composerRef.current?.acceptsText() || onQuoteToSidePanel
          ? readNativeChatQuotableSelection(root)
          : null
      }
      onSelectionSettled={copyTranscriptSelectionOnSelect}
      canShowPrimary={() => composerRef.current?.acceptsText() === true}
      onAdd={(text) => composerRef.current?.appendText(formatNativeChatQuote(text))}
      secondaryAction={
        onQuoteToSidePanel
          ? {
              label: t('components.native-chat.sidePanel.askSelection', 'Ask in side chat'),
              icon: <PanelRight />,
              onSelect: onQuoteToSidePanel
            }
          : undefined
      }
    />
  )
}
