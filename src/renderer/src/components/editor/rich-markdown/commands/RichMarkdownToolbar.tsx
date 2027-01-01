import React, { useRef } from 'react'
import { useEditorState, type Editor } from '@tiptap/react'
import {
  ChevronRight,
  Code2,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  ImageIcon,
  Link as LinkIcon,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  Pilcrow,
  Plus,
  Quote,
  Sigma,
  Table2
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { RichMarkdownToolbarButton } from './RichMarkdownToolbarButton'
import { useTranslate } from '@/i18n/use-translate'
import { slashCommands } from './rich-markdown-slash-command-catalog'
import {
  isRichMarkdownBlockInsertDisabled,
  isSelectionInTable,
  type SlashCommandId
} from './rich-markdown-slash-command-primitives'
import { toggleRichMarkdownChecklist } from '../tables/rich-markdown-cell-checkbox-toggle'

type RichMarkdownToolbarProps = {
  editor: Editor | null
  disabled?: boolean
  onToggleLink: () => void
  onImagePick: () => void
}

function Separator(): React.JSX.Element {
  return <div className="rich-markdown-toolbar-separator" />
}

function runToolbarSlashCommand(editor: Editor | null, id: SlashCommandId): boolean {
  if (!editor || !editor.isEditable || isRichMarkdownBlockInsertDisabled(editor, id)) {
    return false
  }
  const command = slashCommands.find((entry) => entry.id === id)
  if (!command) {
    return false
  }
  editor.commands.focus()
  command.run(editor)
  return true
}

const HEADING_COMMAND_IDS: Record<1 | 2 | 3 | 4 | 5, SlashCommandId> = {
  1: 'heading-1',
  2: 'heading-2',
  3: 'heading-3',
  4: 'heading-4',
  5: 'heading-5'
}

function toggleToolbarHeading(editor: Editor | null, level: 1 | 2 | 3 | 4 | 5): boolean {
  const commandId = HEADING_COMMAND_IDS[level]
  if (!editor || !editor.isEditable || isRichMarkdownBlockInsertDisabled(editor, commandId)) {
    return false
  }
  return editor.chain().focus().toggleHeading({ level }).run()
}

function RichMarkdownInsertMenu({
  editor,
  inTable,
  disabled
}: {
  editor: Editor | null
  inTable: boolean
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const runOnClose = useRef<(() => void) | null>(null)
  const label = t('editor.richMarkdown.toolbar.insert', 'Insert')

  // The closing menu takes the focus, so what an action opens (the LaTeX field) must come after it.
  const selectAndRun = (action: () => void): void => {
    runOnClose.current = action
  }

  return (
    <DropdownMenu>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                disabled={disabled}
                className="rich-markdown-toolbar-button"
                aria-label={label}
                onMouseDown={(event) => event.preventDefault()}
              >
                <Plus className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {label}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <DropdownMenuContent
        align="end"
        side="bottom"
        onCloseAutoFocus={(event) => {
          const run = runOnClose.current
          runOnClose.current = null
          if (run) {
            event.preventDefault()
            // The focus command waits a frame and would take the focus back.
            editor?.view.focus()
            run()
          }
        }}
      >
        <DropdownMenuItem
          disabled={disabled || isRichMarkdownBlockInsertDisabled(editor, 'code-block', inTable)}
          onSelect={() => selectAndRun(() => runToolbarSlashCommand(editor, 'code-block'))}
        >
          <Code2 className="size-3.5" />
          {t('editor.richMarkdown.toolbar.codeBlock', 'Code block')}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={disabled || isRichMarkdownBlockInsertDisabled(editor, 'math-block', inTable)}
          onSelect={() => selectAndRun(() => runToolbarSlashCommand(editor, 'math-block'))}
        >
          <Sigma className="size-3.5" />
          {t('editor.richMarkdown.toolbar.math', 'Math')}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={disabled || isRichMarkdownBlockInsertDisabled(editor, 'divider', inTable)}
          onSelect={() => selectAndRun(() => runToolbarSlashCommand(editor, 'divider'))}
        >
          <Minus className="size-3.5" />
          {t('auto.components.editor.rich.markdown.slash.commands.ae8377cf6b', 'Divider')}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={disabled || isRichMarkdownBlockInsertDisabled(editor, 'toggle-text', inTable)}
          onSelect={() => selectAndRun(() => runToolbarSlashCommand(editor, 'toggle-text'))}
        >
          <ChevronRight className="size-3.5" />
          {t('auto.components.editor.RichMarkdownToolbar.d1bbf9a835', 'Collapsible section')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={disabled || isRichMarkdownBlockInsertDisabled(editor, 'heading-4', inTable)}
          onSelect={() => selectAndRun(() => toggleToolbarHeading(editor, 4))}
        >
          <Heading4 className="size-3.5" />
          {t('auto.components.editor.RichMarkdownToolbar.b05e14620d', 'Heading 4')}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={disabled || isRichMarkdownBlockInsertDisabled(editor, 'heading-5', inTable)}
          onSelect={() => selectAndRun(() => toggleToolbarHeading(editor, 5))}
        >
          <Heading5 className="size-3.5" />
          {t('auto.components.editor.RichMarkdownToolbar.6bbf827ef5', 'Heading 5')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function RichMarkdownToolbar({
  editor,
  disabled = false,
  onToggleLink,
  onImagePick
}: RichMarkdownToolbarProps): React.JSX.Element {
  const t = useTranslate()
  const toolbarState = useEditorState({
    editor,
    selector: (snapshot) => ({
      inTable: isSelectionInTable(snapshot.editor?.state),
      isEditable: Boolean(snapshot.editor?.isEditable)
    }),
    equalityFn: (prev, next) =>
      prev?.inTable === next?.inTable && prev?.isEditable === next?.isEditable
  })
  const inTable = toolbarState?.inTable ?? false
  const isReadOnly = disabled || (editor !== null && !toolbarState?.isEditable)
  return (
    <div className="rich-markdown-editor-toolbar">
      <RichMarkdownToolbarButton
        active={false}
        disabled={isReadOnly}
        label={t('auto.components.editor.RichMarkdownToolbar.b462641ed2', 'Body text')}
        onClick={() => editor?.chain().focus().setParagraph().run()}
      >
        <Pilcrow className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        disabled={isReadOnly || isRichMarkdownBlockInsertDisabled(editor, 'heading-1', inTable)}
        label={t('auto.components.editor.RichMarkdownToolbar.abb5100a3d', 'Heading 1')}
        onClick={() => toggleToolbarHeading(editor, 1)}
      >
        <Heading1 className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        disabled={isReadOnly || isRichMarkdownBlockInsertDisabled(editor, 'heading-2', inTable)}
        label={t('auto.components.editor.RichMarkdownToolbar.d34a2021c8', 'Heading 2')}
        onClick={() => toggleToolbarHeading(editor, 2)}
      >
        <Heading2 className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        disabled={isReadOnly || isRichMarkdownBlockInsertDisabled(editor, 'heading-3', inTable)}
        label={t('auto.components.editor.RichMarkdownToolbar.cf5817d827', 'Heading 3')}
        onClick={() => toggleToolbarHeading(editor, 3)}
      >
        <Heading3 className="size-3.5" />
      </RichMarkdownToolbarButton>
      <Separator />
      <RichMarkdownToolbarButton
        active={false}
        disabled={isReadOnly}
        label={t('auto.components.editor.RichMarkdownToolbar.4f9e789fe0', 'Bold')}
        onClick={() => editor?.chain().focus().toggleBold().run()}
      >
        B
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        disabled={isReadOnly}
        label={t('auto.components.editor.RichMarkdownToolbar.6b4ccf9493', 'Italic')}
        onClick={() => editor?.chain().focus().toggleItalic().run()}
      >
        I
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        disabled={isReadOnly}
        label={t('auto.components.editor.RichMarkdownToolbar.0bea19a988', 'Strike')}
        onClick={() => editor?.chain().focus().toggleStrike().run()}
      >
        S
      </RichMarkdownToolbarButton>
      <Separator />
      <RichMarkdownToolbarButton
        active={false}
        disabled={isReadOnly}
        label={t('auto.components.editor.RichMarkdownToolbar.5d1539e5a9', 'Bullet list')}
        onClick={() => editor?.chain().focus().toggleBulletList().run()}
      >
        <List className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        disabled={isReadOnly}
        label={t('auto.components.editor.RichMarkdownToolbar.31630ed66e', 'Numbered list')}
        onClick={() => editor?.chain().focus().toggleOrderedList().run()}
      >
        <ListOrdered className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        disabled={isReadOnly}
        label={t('auto.components.editor.RichMarkdownToolbar.f97031be09', 'Checklist')}
        onClick={() => (editor ? toggleRichMarkdownChecklist(editor) : undefined)}
      >
        <ListTodo className="size-3.5" />
      </RichMarkdownToolbarButton>
      <Separator />
      <RichMarkdownToolbarButton
        active={false}
        disabled={isReadOnly}
        label={t('auto.components.editor.RichMarkdownToolbar.f6a51cb9af', 'Quote')}
        onClick={() => editor?.chain().focus().toggleBlockquote().run()}
      >
        <Quote className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        disabled={isReadOnly}
        label={t('auto.components.editor.RichMarkdownToolbar.6d52624712', 'Link')}
        onClick={onToggleLink}
      >
        <LinkIcon className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        disabled={isReadOnly}
        label={t('auto.components.editor.RichMarkdownToolbar.e935c6b61e', 'Image')}
        onClick={onImagePick}
      >
        <ImageIcon className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        disabled={isReadOnly || isRichMarkdownBlockInsertDisabled(editor, 'table', inTable)}
        label={t('auto.components.editor.rich.markdown.slash.commands.19ea597868', 'Table')}
        onClick={() => runToolbarSlashCommand(editor, 'table')}
      >
        <Table2 className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownInsertMenu editor={editor} inTable={inTable} disabled={isReadOnly} />
    </div>
  )
}
