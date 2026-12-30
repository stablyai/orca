import type { RefObject } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { applyMarkdownCommand } from './native-chat-markdown-toolbar-actions'
import { NativeChatMarkdownEmojiButton } from './NativeChatMarkdownEmojiButton'
import { NativeChatMarkdownMoreMenu } from './NativeChatMarkdownMoreMenu'
import { NativeChatMarkdownToolbarButton } from './NativeChatMarkdownToolbarButton'
import {
  useNativeChatMarkdownItems,
  type NativeChatMarkdownItemGroupId
} from './use-native-chat-markdown-items'

export type NativeChatMarkdownToolbarGroupId = NativeChatMarkdownItemGroupId | 'insert'

/** One group of formatting buttons in the composer's bottom row; the message stays Markdown source. */
export function NativeChatMarkdownToolbarGroup({
  group,
  inputRef,
  disabled,
  divided = false,
  onApplied
}: {
  group: NativeChatMarkdownToolbarGroupId
  inputRef: RefObject<NativeChatComposerInput | null>
  disabled: boolean
  /** Draws a line before the group, to set it off from the controls beside it. */
  divided?: boolean
  onApplied?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const items = useNativeChatMarkdownItems()
  const formatting = t('components.native-chat.markdownToolbar.label', 'Formatting')

  return (
    <div role="group" aria-label={formatting} className="flex shrink-0 items-center gap-0.5">
      {divided ? <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" /> : null}
      {group === 'insert' ? (
        <>
          <NativeChatMarkdownEmojiButton inputRef={inputRef} disabled={disabled} />
          <NativeChatMarkdownMoreMenu inputRef={inputRef} disabled={disabled} />
        </>
      ) : (
        items[group].map((entry) => (
          <NativeChatMarkdownToolbarButton
            key={entry.command}
            label={entry.label}
            icon={entry.icon}
            disabled={disabled}
            onClick={() => {
              applyMarkdownCommand(inputRef.current, entry.command)
              onApplied?.()
            }}
          />
        ))
      )}
    </div>
  )
}
