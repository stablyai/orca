import {
  Bold,
  Italic,
  Link,
  List,
  ListOrdered,
  ListTodo,
  Quote,
  SquareCode,
  Strikethrough,
  type LucideIcon
} from 'lucide-react'
import type { RefObject } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import type { MarkdownFormatCommand } from './native-chat-markdown-format'
import { applyMarkdownCommand } from './native-chat-markdown-toolbar-actions'
import { NativeChatMarkdownEmojiButton } from './NativeChatMarkdownEmojiButton'
import { NativeChatMarkdownMoreMenu } from './NativeChatMarkdownMoreMenu'
import { NativeChatMarkdownToolbarButton } from './NativeChatMarkdownToolbarButton'

type ToolbarItem = { command: MarkdownFormatCommand; icon: LucideIcon; label: string }

export type NativeChatMarkdownToolbarGroupId = 'text' | 'lists' | 'blocks' | 'insert'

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
  const item = (command: MarkdownFormatCommand, icon: LucideIcon, label: string): ToolbarItem => ({
    command,
    icon,
    label
  })
  const formatting = t('components.native-chat.markdownToolbar.label', 'Formatting')
  const items: Record<Exclude<NativeChatMarkdownToolbarGroupId, 'insert'>, ToolbarItem[]> = {
    text: [
      item('bold', Bold, t('components.native-chat.markdownToolbar.bold', 'Bold')),
      item('italic', Italic, t('components.native-chat.markdownToolbar.italic', 'Italic')),
      item(
        'strike',
        Strikethrough,
        t('components.native-chat.markdownToolbar.strike', 'Strikethrough')
      )
    ],
    lists: [
      item(
        'bulletList',
        List,
        t('components.native-chat.markdownToolbar.bulletList', 'Bulleted list')
      ),
      item(
        'numberedList',
        ListOrdered,
        t('components.native-chat.markdownToolbar.numberedList', 'Numbered list')
      ),
      item('taskList', ListTodo, t('components.native-chat.markdownToolbar.taskList', 'Task list'))
    ],
    blocks: [
      item('quote', Quote, t('components.native-chat.markdownToolbar.quote', 'Quote')),
      item('link', Link, t('components.native-chat.markdownToolbar.link', 'Link')),
      item(
        'codeBlock',
        SquareCode,
        t('components.native-chat.markdownToolbar.codeBlock', 'Code block')
      )
    ]
  }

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
