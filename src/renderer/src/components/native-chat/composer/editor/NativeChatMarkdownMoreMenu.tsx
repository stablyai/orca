import {
  Code,
  Columns3,
  Ellipsis,
  Heading,
  IndentDecrease,
  IndentIncrease,
  Minus,
  Redo2,
  RemoveFormatting,
  Table,
  Trash2,
  Undo2
} from 'lucide-react'
import { Fragment, useContext, useState, type RefObject } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatFoldedControlsContext } from '../controls/native-chat-folded-controls'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import {
  headingLevelAt,
  markdownFormatEdit,
  markdownTableInsert,
  type MarkdownFormatCommand
} from './native-chat-markdown-format'
import {
  applyMarkdownCommand,
  applyMarkdownPlan,
  indentMarkdown,
  returnFocusToComposer
} from './native-chat-markdown-toolbar-actions'
import { NativeChatMarkdownTableGrid } from './NativeChatMarkdownTableGrid'
import { NativeChatMarkdownToolbarButton } from './NativeChatMarkdownToolbarButton'
import {
  MARKDOWN_ITEM_GROUPS,
  markdownControlId,
  useNativeChatMarkdownItems
} from './use-native-chat-markdown-items'

type TableCommand = Extract<MarkdownFormatCommand, `table${string}`>

const TABLE_COMMANDS: readonly TableCommand[] = [
  'tableInsertColumnRight',
  'tableInsertColumnLeft',
  'tableInsertRowAbove',
  'tableInsertRowBelow',
  'tableDeleteColumn',
  'tableDeleteRow',
  'tableDelete'
]

/** What the caret allows, read as the menu opens. */
type MenuContext = { heading: number | null; table: ReadonlySet<TableCommand> }

function readContext(input: NativeChatComposerInput | null): MenuContext {
  if (!input) {
    return { heading: null, table: new Set() }
  }
  const { value, selectionStart, selectionEnd } = input
  const changes = (command: TableCommand): boolean => {
    const edit = markdownFormatEdit(value, selectionStart, selectionEnd, command)
    return edit.from !== edit.to || edit.insert !== ''
  }
  return {
    heading: headingLevelAt(value, selectionStart, selectionEnd),
    table: new Set(TABLE_COMMANDS.filter(changes))
  }
}

/** The formatting commands behind the toolbar's "…" button, led by the groups the row has no room for. */
export function NativeChatMarkdownMoreMenu({
  inputRef,
  disabled
}: {
  inputRef: RefObject<NativeChatComposerInput | null>
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const items = useNativeChatMarkdownItems()
  const folded = useContext(NativeChatFoldedControlsContext)
  const [context, setContext] = useState<MenuContext>(() => readContext(null))
  const apply = (command: MarkdownFormatCommand): void =>
    applyMarkdownCommand(inputRef.current, command)

  const textStyles = [
    {
      level: 1,
      command: 'heading1',
      className: 'text-lg font-semibold',
      label: t('components.native-chat.markdownToolbar.heading1', 'Heading 1')
    },
    {
      level: 2,
      command: 'heading2',
      className: 'text-base font-semibold',
      label: t('components.native-chat.markdownToolbar.heading2', 'Heading 2')
    },
    {
      level: 3,
      command: 'heading3',
      className: 'font-semibold',
      label: t('components.native-chat.markdownToolbar.heading3', 'Heading 3')
    },
    {
      level: 0,
      command: 'paragraph',
      className: '',
      label: t('components.native-chat.markdownToolbar.paragraph', 'Paragraph')
    }
  ] as const

  const tableItem = (command: TableCommand, label: string): React.JSX.Element => (
    <DropdownMenuItem disabled={!context.table.has(command)} onSelect={() => apply(command)}>
      {label}
    </DropdownMenuItem>
  )

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) {
          setContext(readContext(inputRef.current))
        }
      }}
    >
      <DropdownMenuTrigger asChild>
        <NativeChatMarkdownToolbarButton
          label={t('components.native-chat.markdownToolbar.moreFormatting', 'More formatting')}
          icon={Ellipsis}
          disabled={disabled}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        onCloseAutoFocus={(event) => returnFocusToComposer(event, inputRef)}
      >
        {MARKDOWN_ITEM_GROUPS.filter((group) => folded.includes(markdownControlId(group))).map(
          (group) => (
            <Fragment key={group}>
              {items[group].map(({ command, icon: Icon, label }) => (
                <DropdownMenuItem key={command} onSelect={() => apply(command)}>
                  <Icon />
                  {label}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
            </Fragment>
          )
        )}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Heading />
            {t('components.native-chat.markdownToolbar.textStyle', 'Text style')}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup value={String(context.heading)}>
              {textStyles.map((style) => (
                <DropdownMenuRadioItem
                  key={style.command}
                  value={String(style.level)}
                  indicator="check"
                  className={style.className}
                  // Picking the checked style keeps it; the command alone would remove a heading.
                  onSelect={() => {
                    if (context.heading !== style.level) {
                      apply(style.command)
                    }
                  }}
                >
                  {style.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem onSelect={() => apply('inlineCode')}>
          <Code />
          {t('components.native-chat.markdownToolbar.inlineCode', 'Inline code')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => apply('clearFormatting')}>
          <RemoveFormatting />
          {t('components.native-chat.markdownToolbar.clearFormatting', 'Clear all formatting')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => indentMarkdown(inputRef.current, true)}>
          <IndentDecrease />
          {t('components.native-chat.markdownToolbar.outdent', 'Decrease indent')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => indentMarkdown(inputRef.current, false)}>
          <IndentIncrease />
          {t('components.native-chat.markdownToolbar.indent', 'Increase indent')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => apply('horizontalRule')}>
          <Minus />
          {t('components.native-chat.markdownToolbar.horizontalRule', 'Insert horizontal rule')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Table />
            {t('components.native-chat.markdownToolbar.insertTable', 'Insert table')}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <NativeChatMarkdownTableGrid
              onPick={(columns, rows) =>
                applyMarkdownPlan(inputRef.current, (text, start, end) =>
                  markdownTableInsert(text, start, end, columns, rows)
                )
              }
            />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Columns3 />
            {t('components.native-chat.markdownToolbar.insertColumnOrRow', 'Insert column or row')}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {tableItem(
              'tableInsertColumnRight',
              t(
                'components.native-chat.markdownToolbar.tableInsertColumnRight',
                'Insert column to the right'
              )
            )}
            {tableItem(
              'tableInsertColumnLeft',
              t(
                'components.native-chat.markdownToolbar.tableInsertColumnLeft',
                'Insert column to the left'
              )
            )}
            {tableItem(
              'tableInsertRowAbove',
              t('components.native-chat.markdownToolbar.tableInsertRowAbove', 'Insert row above')
            )}
            {tableItem(
              'tableInsertRowBelow',
              t('components.native-chat.markdownToolbar.tableInsertRowBelow', 'Insert row below')
            )}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Trash2 />
            {t(
              'components.native-chat.markdownToolbar.deleteTableParts',
              'Delete column, row, or table'
            )}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {tableItem(
              'tableDeleteColumn',
              t('components.native-chat.markdownToolbar.tableDeleteColumn', 'Delete column')
            )}
            {tableItem(
              'tableDeleteRow',
              t('components.native-chat.markdownToolbar.tableDeleteRow', 'Delete row')
            )}
            {tableItem(
              'tableDelete',
              t('components.native-chat.markdownToolbar.tableDelete', 'Delete table')
            )}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => inputRef.current?.undo?.()}>
          <Undo2 />
          {t('components.native-chat.markdownToolbar.undo', 'Undo')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => inputRef.current?.redo?.()}>
          <Redo2 />
          {t('components.native-chat.markdownToolbar.redo', 'Redo')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
