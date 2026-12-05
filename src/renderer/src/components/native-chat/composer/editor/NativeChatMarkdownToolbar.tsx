import {
  Bold,
  ChevronDown,
  Code,
  Columns3,
  Heading,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link,
  List,
  ListOrdered,
  Minus,
  Quote,
  Redo2,
  RemoveFormatting,
  Rows3,
  SquareCode,
  Strikethrough,
  Table,
  Trash2,
  Undo2,
  type LucideIcon
} from 'lucide-react'
import { Fragment, type ReactNode, type RefObject } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { markdownFormatEdit, type MarkdownFormatCommand } from './native-chat-markdown-format'

type ToolbarItem = { command: MarkdownFormatCommand; icon: LucideIcon; label: string }

type ToolbarItems = {
  inline: ToolbarItem[]
  lists: ToolbarItem[]
  inserts: ToolbarItem[]
  textStyle: ToolbarItem[]
  table: ToolbarItem[][]
}

type NativeChatMarkdownToolbarProps = {
  inputRef: RefObject<NativeChatComposerInput | null>
  disabled: boolean
}

type Translate = ReturnType<typeof useTranslate>

function applyFormat(input: NativeChatComposerInput | null, command: MarkdownFormatCommand): void {
  if (!input || input.disabled || !input.insertText) {
    return
  }
  const edit = markdownFormatEdit(input.value, input.selectionStart, input.selectionEnd, command)
  input.focus()
  if (edit.from !== edit.to || edit.insert !== '') {
    input.setSelectionRange(edit.from, edit.to)
    input.insertText(edit.insert)
  }
  input.setSelectionRange(edit.selectionStart, edit.selectionEnd)
}

// Indent, outdent, undo and redo already live in the composer's key handling, so the toolbar sends
// the same key events to the editor rather than repeating their logic.
function sendKey(input: NativeChatComposerInput | null, init: KeyboardEventInit): void {
  if (!input || input.disabled) {
    return
  }
  input.focus()
  const target = document.activeElement
  if (!(target instanceof HTMLElement)) {
    return
  }
  target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
}

function modifierKey(): Pick<KeyboardEventInit, 'ctrlKey' | 'metaKey'> {
  const isMac = /Mac/.test(navigator.platform)
  return { ctrlKey: !isMac, metaKey: isMac }
}

function IconButton({
  label,
  icon: Icon,
  disabled,
  onClick
}: {
  label: string
  icon: LucideIcon
  disabled: boolean
  onClick: () => void
}): React.JSX.Element {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      title={label}
      aria-label={label}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      <Icon />
    </Button>
  )
}

/** A toolbar button that opens a menu of commands, such as the text style or the table actions. */
function ToolbarMenu({
  label,
  icon: Icon,
  disabled,
  children
}: {
  label: string
  icon: LucideIcon
  disabled: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          title={label}
          aria-label={label}
          disabled={disabled}
          onMouseDown={(event) => event.preventDefault()}
        >
          <Icon />
          <ChevronDown className="size-2.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">{children}</DropdownMenuContent>
    </DropdownMenu>
  )
}

function MenuCommand({
  item,
  onApply
}: {
  item: ToolbarItem
  onApply: (command: MarkdownFormatCommand) => void
}): React.JSX.Element {
  const Icon = item.icon
  return (
    <DropdownMenuItem onSelect={() => onApply(item.command)}>
      <Icon />
      {item.label}
    </DropdownMenuItem>
  )
}

function buildItems(t: Translate): ToolbarItems {
  const item = (command: MarkdownFormatCommand, icon: LucideIcon, label: string): ToolbarItem => ({
    command,
    icon,
    label
  })
  return {
    inline: [
      item('bold', Bold, t('components.native-chat.markdownToolbar.bold', 'Bold')),
      item('italic', Italic, t('components.native-chat.markdownToolbar.italic', 'Italic')),
      item(
        'strike',
        Strikethrough,
        t('components.native-chat.markdownToolbar.strike', 'Strikethrough')
      ),
      item(
        'inlineCode',
        Code,
        t('components.native-chat.markdownToolbar.inlineCode', 'Inline code')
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
      item('quote', Quote, t('components.native-chat.markdownToolbar.quote', 'Quote'))
    ],
    inserts: [
      item('link', Link, t('components.native-chat.markdownToolbar.link', 'Link')),
      item(
        'codeBlock',
        SquareCode,
        t('components.native-chat.markdownToolbar.codeBlock', 'Code block')
      ),
      item(
        'horizontalRule',
        Minus,
        t('components.native-chat.markdownToolbar.horizontalRule', 'Horizontal rule')
      )
    ],
    textStyle: [
      item('heading1', Heading, t('components.native-chat.markdownToolbar.heading1', 'Heading 1')),
      item('heading2', Heading, t('components.native-chat.markdownToolbar.heading2', 'Heading 2')),
      item('heading3', Heading, t('components.native-chat.markdownToolbar.heading3', 'Heading 3')),
      item('paragraph', Heading, t('components.native-chat.markdownToolbar.paragraph', 'Paragraph'))
    ],
    table: [
      [
        item(
          'table',
          Table,
          t('components.native-chat.markdownToolbar.insertTable', 'Insert table')
        )
      ],
      [
        item(
          'tableInsertRowAbove',
          Rows3,
          t('components.native-chat.markdownToolbar.tableInsertRowAbove', 'Insert row above')
        ),
        item(
          'tableInsertRowBelow',
          Rows3,
          t('components.native-chat.markdownToolbar.tableInsertRowBelow', 'Insert row below')
        ),
        item(
          'tableInsertColumnLeft',
          Columns3,
          t('components.native-chat.markdownToolbar.tableInsertColumnLeft', 'Insert column left')
        ),
        item(
          'tableInsertColumnRight',
          Columns3,
          t('components.native-chat.markdownToolbar.tableInsertColumnRight', 'Insert column right')
        )
      ],
      [
        item(
          'tableDeleteRow',
          Trash2,
          t('components.native-chat.markdownToolbar.tableDeleteRow', 'Delete row')
        ),
        item(
          'tableDeleteColumn',
          Trash2,
          t('components.native-chat.markdownToolbar.tableDeleteColumn', 'Delete column')
        ),
        item(
          'tableDelete',
          Trash2,
          t('components.native-chat.markdownToolbar.tableDelete', 'Delete table')
        )
      ]
    ]
  }
}

function Divider(): React.JSX.Element {
  return <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />
}

export function NativeChatMarkdownToolbar({
  inputRef,
  disabled
}: NativeChatMarkdownToolbarProps): React.JSX.Element {
  const t = useTranslate()
  const items = buildItems(t)
  const apply = (command: MarkdownFormatCommand): void => applyFormat(inputRef.current, command)
  const send = (init: KeyboardEventInit): void => sendKey(inputRef.current, init)
  const button = (entry: ToolbarItem): React.JSX.Element => (
    <IconButton
      key={entry.command}
      label={entry.label}
      icon={entry.icon}
      disabled={disabled}
      onClick={() => apply(entry.command)}
    />
  )

  return (
    <div
      role="toolbar"
      aria-label={t('components.native-chat.markdownToolbar.label', 'Formatting')}
      className="scrollbar-sleek flex items-center gap-0.5 overflow-x-auto px-2 pt-1"
    >
      <div className="flex shrink-0 items-center gap-0.5">
        <ToolbarMenu
          label={t('components.native-chat.markdownToolbar.textStyle', 'Text style')}
          icon={Heading}
          disabled={disabled}
        >
          {items.textStyle.map((entry) => (
            <MenuCommand key={entry.command} item={entry} onApply={apply} />
          ))}
        </ToolbarMenu>
      </div>
      <Divider />
      <div className="flex shrink-0 items-center gap-0.5">{items.inline.map(button)}</div>
      <Divider />
      <div className="flex shrink-0 items-center gap-0.5">{items.lists.map(button)}</div>
      <Divider />
      <div className="flex shrink-0 items-center gap-0.5">
        {items.inserts.map(button)}
        <ToolbarMenu
          label={t('components.native-chat.markdownToolbar.tableMenu', 'Table')}
          icon={Table}
          disabled={disabled}
        >
          {items.table.map((group, groupIndex) => (
            <Fragment key={group[0].command}>
              {groupIndex > 0 ? <DropdownMenuSeparator /> : null}
              {group.map((entry) => (
                <MenuCommand key={entry.command} item={entry} onApply={apply} />
              ))}
            </Fragment>
          ))}
        </ToolbarMenu>
      </div>
      <Divider />
      <div className="flex shrink-0 items-center gap-0.5">
        <IconButton
          label={t('components.native-chat.markdownToolbar.outdent', 'Decrease indent')}
          icon={IndentDecrease}
          disabled={disabled}
          onClick={() => send({ key: 'Tab', code: 'Tab', shiftKey: true })}
        />
        <IconButton
          label={t('components.native-chat.markdownToolbar.indent', 'Increase indent')}
          icon={IndentIncrease}
          disabled={disabled}
          onClick={() => send({ key: 'Tab', code: 'Tab' })}
        />
        <IconButton
          label={t('components.native-chat.markdownToolbar.clearFormatting', 'Clear formatting')}
          icon={RemoveFormatting}
          disabled={disabled}
          onClick={() => apply('clearFormatting')}
        />
      </div>
      <Divider />
      <div className="flex shrink-0 items-center gap-0.5">
        <IconButton
          label={t('components.native-chat.markdownToolbar.undo', 'Undo')}
          icon={Undo2}
          disabled={disabled}
          onClick={() => send({ key: 'z', code: 'KeyZ', ...modifierKey() })}
        />
        <IconButton
          label={t('components.native-chat.markdownToolbar.redo', 'Redo')}
          icon={Redo2}
          disabled={disabled}
          onClick={() => send({ key: 'y', code: 'KeyY', ...modifierKey() })}
        />
      </div>
    </div>
  )
}
