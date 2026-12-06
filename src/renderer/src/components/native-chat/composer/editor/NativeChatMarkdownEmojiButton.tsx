import { Smile } from 'lucide-react'
import { Suspense, useRef, useState, type RefObject } from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { returnFocusToComposer } from './native-chat-markdown-toolbar-actions'
import { NativeChatMarkdownToolbarButton } from './NativeChatMarkdownToolbarButton'

const NativeChatMarkdownEmojiPanel = lazyWithPreload(
  () =>
    import('./NativeChatMarkdownEmojiPanel').then((module) => ({
      default: module.NativeChatMarkdownEmojiPanel
    })),
  { reloadKey: 'native-chat-markdown-emoji-panel' }
)

/** Inserts an emoji at the caret; Markdown takes it as the character itself. */
export function NativeChatMarkdownEmojiButton({
  inputRef,
  disabled
}: {
  inputRef: RefObject<NativeChatComposerInput | null>
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const picked = useRef(false)

  const pick = (emoji: string): void => {
    const input = inputRef.current
    if (input && !input.disabled) {
      input.insertText?.(emoji)
    }
    picked.current = true
    setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <NativeChatMarkdownToolbarButton
          label={t('components.native-chat.markdownToolbar.emoji', 'Emoji')}
          icon={Smile}
          disabled={disabled}
          onPointerEnter={NativeChatMarkdownEmojiPanel.preload}
          onFocus={NativeChatMarkdownEmojiPanel.preload}
        />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        className="w-auto"
        // The picker's keys stay in the picker.
        onKeyDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => {
          if (picked.current) {
            picked.current = false
            returnFocusToComposer(event, inputRef)
          }
        }}
      >
        {open ? (
          <div className="p-2">
            <Suspense fallback={<div className="h-80 w-72" />}>
              <NativeChatMarkdownEmojiPanel onPick={pick} />
            </Suspense>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
