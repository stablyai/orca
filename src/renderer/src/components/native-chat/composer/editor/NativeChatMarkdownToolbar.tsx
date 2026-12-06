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

function Divider(): React.JSX.Element {
  return <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />
}

/** Formatting for what Markdown can express; the message stays Markdown source. */
export function NativeChatMarkdownToolbar({
  inputRef,
  disabled
}: {
  inputRef: RefObject<NativeChatComposerInput | null>
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const item = (command: MarkdownFormatCommand, icon: LucideIcon, label: string): ToolbarItem => ({
    command,
    icon,
    label
  })
  const groups: ToolbarItem[][] = [
    [
      item('bold', Bold, t('components.native-chat.markdownToolbar.bold', 'Bold')),
      item('italic', Italic, t('components.native-chat.markdownToolbar.italic', 'Italic')),
      item(
        'strike',
        Strikethrough,
        t('components.native-chat.markdownToolbar.strike', 'Strikethrough')
      )
    ],
    [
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
    [
      item('quote', Quote, t('components.native-chat.markdownToolbar.quote', 'Quote')),
      item('link', Link, t('components.native-chat.markdownToolbar.link', 'Link')),
      item(
        'codeBlock',
        SquareCode,
        t('components.native-chat.markdownToolbar.codeBlock', 'Code block')
      )
    ]
  ]

  return (
    <div
      role="toolbar"
      aria-label={t('components.native-chat.markdownToolbar.label', 'Formatting')}
      // A narrow composer wraps whole groups, so no button is pushed out of reach.
      className="flex flex-wrap items-center gap-0.5 px-2 pt-1"
    >
      {groups.map((group) => (
        <div key={group[0].command} className="flex shrink-0 items-center gap-0.5">
          {group.map((entry) => (
            <NativeChatMarkdownToolbarButton
              key={entry.command}
              label={entry.label}
              icon={entry.icon}
              disabled={disabled}
              onClick={() => applyMarkdownCommand(inputRef.current, entry.command)}
            />
          ))}
          <Divider />
        </div>
      ))}
      <div className="flex shrink-0 items-center gap-0.5">
        <NativeChatMarkdownEmojiButton inputRef={inputRef} disabled={disabled} />
        <NativeChatMarkdownMoreMenu inputRef={inputRef} disabled={disabled} />
      </div>
    </div>
  )
}
