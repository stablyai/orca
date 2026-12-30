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
import { useTranslate } from '@/i18n/use-translate'
import type { MarkdownFormatCommand } from './native-chat-markdown-format'

export type NativeChatMarkdownItem = {
  command: MarkdownFormatCommand
  icon: LucideIcon
  label: string
}

/** The groups of plain formatting buttons, in toolbar order. */
export const MARKDOWN_ITEM_GROUPS = ['text', 'lists', 'blocks'] as const

export type NativeChatMarkdownItemGroupId = (typeof MARKDOWN_ITEM_GROUPS)[number]

/** The composer control a group is, for the row and for the menu it folds into. */
export function markdownControlId(group: NativeChatMarkdownItemGroupId | 'insert'): string {
  return `markdown-${group}`
}

/** What each group offers, for its toolbar buttons and for the menu it folds into. */
export function useNativeChatMarkdownItems(): Record<
  NativeChatMarkdownItemGroupId,
  NativeChatMarkdownItem[]
> {
  const t = useTranslate()
  const item = (
    command: MarkdownFormatCommand,
    icon: LucideIcon,
    label: string
  ): NativeChatMarkdownItem => ({ command, icon, label })
  return {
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
}
