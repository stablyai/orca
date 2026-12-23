import React, { useMemo } from 'react'
import type { Editor } from '@tiptap/react'
import { EmojiPicker } from '@/components/ui/emoji-picker'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { useTranslate } from '@/i18n/use-translate'
import { useDismissWhenEditorHidden } from './use-dismiss-when-editor-hidden'

type RichMarkdownEmojiMenuProps = {
  editor: Editor | null
  anchorElement: HTMLDivElement | null
  left: number
  top: number
  onClose: () => void
}

export function RichMarkdownEmojiMenu({
  editor,
  anchorElement,
  left,
  top,
  onClose
}: RichMarkdownEmojiMenuProps): React.JSX.Element {
  const t = useTranslate()
  const isDark = useDocumentDarkTheme()
  useDismissWhenEditorHidden(anchorElement, onClose)
  const virtualRef = useMemo(
    () => ({
      current: {
        contextElement: anchorElement ?? undefined,
        getBoundingClientRect: () => {
          const rect = anchorElement?.getBoundingClientRect()
          return new DOMRect((rect?.left ?? 0) + left, (rect?.top ?? 0) + top, 0, 0)
        }
      }
    }),
    [anchorElement, left, top]
  )
  const insertEmoji = (emoji: string): void => {
    editor?.chain().focus().insertContent(emoji).run()
    onClose()
  }

  return (
    <Popover open onOpenChange={(open) => !open && onClose()}>
      <PopoverAnchor virtualRef={virtualRef} />
      <PopoverContent
        align="start"
        sideOffset={0}
        collisionPadding={8}
        style={{ colorScheme: isDark ? 'dark' : 'light' }}
        aria-label={t(
          'auto.components.editor.RichMarkdownEmojiMenu.chooseEmoji',
          'Choose an emoji'
        )}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={() => editor?.commands.focus()}
      >
        <EmojiPicker
          autoFocusSearch
          height={360}
          onSelect={insertEmoji}
          searchPlaceholder={t(
            'auto.components.settings.RepositoryIconPicker.searchEmojiPlaceholder',
            'Search emoji'
          )}
          surface="popover"
          width={320}
        />
      </PopoverContent>
    </Popover>
  )
}
