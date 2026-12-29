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
  type SlashCommandId
} from './rich-markdown-slash-command-primitives'
import { toggleRichMarkdownChecklist } from '../tables/rich-markdown-cell-checkbox'

type RichMarkdownToolbarProps = {
  editor: Editor | null
  onToggleLink: () => void
  onImagePick: () => void
}

function Separator(): React.JSX.Element {
  return <div className="rich-markdown-toolbar-separator" />
}

function runToolbarSlashCommand(editor: Editor | null, id: SlashCommandId): boolean {
  if (!editor || isRichMarkdownBlockInsertDisabled(editor, id)) {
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

function RichMarkdownInsertMenu({
  editor,
  inTable
}: {
  editor: Editor | null
  inTable: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const restoreEditorFocus = useRef(false)
  const label = t('editor.richMarkdown.toolbar.insert', 'Insert')

  const selectAndRun = (action: () => void): void => {
    restoreEditorFocus.current = true
    action()
  }

  return (
    <DropdownMenu>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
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
          if (restoreEditorFocus.current) {
            event.preventDefault()
            editor?.commands.focus()
          }
          restoreEditorFocus.current = false
        }}
      >
        <DropdownMenuItem
          disabled={inTable && isRichMarkdownBlockInsertDisabled(editor, 'code-block')}
          onSelect={() => selectAndRun(() => runToolbarSlashCommand(editor, 'code-block'))}
        >
          <Code2 className="size-3.5" />
          {t('editor.richMarkdown.toolbar.codeBlock', 'Code block')}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={inTable && isRichMarkdownBlockInsertDisabled(editor, 'math-block')}
          onSelect={() => selectAndRun(() => runToolbarSlashCommand(editor, 'math-block'))}
        >
          <Sigma className="size-3.5" />
          {t('editor.richMarkdown.toolbar.math', 'Math')}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={inTable && isRichMarkdownBlockInsertDisabled(editor, 'divider')}
          onSelect={() => selectAndRun(() => runToolbarSlashCommand(editor, 'divider'))}
        >
          <Minus className="size-3.5" />
          {t('auto.components.editor.rich.markdown.slash.commands.ae8377cf6b', 'Divider')}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={inTable && isRichMarkdownBlockInsertDisabled(editor, 'toggle-text')}
          onSelect={() => selectAndRun(() => runToolbarSlashCommand(editor, 'toggle-text'))}
        >
          <ChevronRight className="size-3.5" />
          {t('auto.components.editor.RichMarkdownToolbar.d1bbf9a835', 'Collapsible section')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() =>
            selectAndRun(() => editor?.chain().focus().toggleHeading({ level: 4 }).run())
          }
        >
          <Heading4 className="size-3.5" />
          {t('auto.components.editor.RichMarkdownToolbar.b05e14620d', 'Heading 4')}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() =>
            selectAndRun(() => editor?.chain().focus().toggleHeading({ level: 5 }).run())
          }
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
  onToggleLink,
  onImagePick
}: RichMarkdownToolbarProps): React.JSX.Element {
  const t = useTranslate()
  const inTable = Boolean(
    useEditorState({
      editor,
      selector: (snapshot) => Boolean(snapshot.editor?.isActive('table'))
    })
  )
  return (
    <div className="rich-markdown-editor-toolbar">
      <RichMarkdownToolbarButton
        active={false}
        label={t('auto.components.editor.RichMarkdownToolbar.b462641ed2', 'Body text')}
        onClick={() => editor?.chain().focus().setParagraph().run()}
      >
        <Pilcrow className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        label={t('auto.components.editor.RichMarkdownToolbar.abb5100a3d', 'Heading 1')}
        onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
      >
        <Heading1 className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        label={t('auto.components.editor.RichMarkdownToolbar.d34a2021c8', 'Heading 2')}
        onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
      >
        <Heading2 className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        label={t('auto.components.editor.RichMarkdownToolbar.cf5817d827', 'Heading 3')}
        onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
      >
        <Heading3 className="size-3.5" />
      </RichMarkdownToolbarButton>
      <Separator />
      <RichMarkdownToolbarButton
        active={false}
        label={t('auto.components.editor.RichMarkdownToolbar.4f9e789fe0', 'Bold')}
        onClick={() => editor?.chain().focus().toggleBold().run()}
      >
        B
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        label={t('auto.components.editor.RichMarkdownToolbar.6b4ccf9493', 'Italic')}
        onClick={() => editor?.chain().focus().toggleItalic().run()}
      >
        I
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        label={t('auto.components.editor.RichMarkdownToolbar.0bea19a988', 'Strike')}
        onClick={() => editor?.chain().focus().toggleStrike().run()}
      >
        S
      </RichMarkdownToolbarButton>
      <Separator />
      <RichMarkdownToolbarButton
        active={false}
        label={t('auto.components.editor.RichMarkdownToolbar.5d1539e5a9', 'Bullet list')}
        onClick={() => editor?.chain().focus().toggleBulletList().run()}
      >
        <List className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        label={t('auto.components.editor.RichMarkdownToolbar.31630ed66e', 'Numbered list')}
        onClick={() => editor?.chain().focus().toggleOrderedList().run()}
      >
        <ListOrdered className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        label={t('auto.components.editor.RichMarkdownToolbar.f97031be09', 'Checklist')}
        onClick={() => (editor ? toggleRichMarkdownChecklist(editor) : undefined)}
      >
        <ListTodo className="size-3.5" />
      </RichMarkdownToolbarButton>
      <Separator />
      <RichMarkdownToolbarButton
        active={false}
        label={t('auto.components.editor.RichMarkdownToolbar.f6a51cb9af', 'Quote')}
        onClick={() => editor?.chain().focus().toggleBlockquote().run()}
      >
        <Quote className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        label={t('auto.components.editor.RichMarkdownToolbar.6d52624712', 'Link')}
        onClick={onToggleLink}
      >
        <LinkIcon className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        label={t('auto.components.editor.RichMarkdownToolbar.e935c6b61e', 'Image')}
        onClick={onImagePick}
      >
        <ImageIcon className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownToolbarButton
        active={false}
        disabled={inTable && isRichMarkdownBlockInsertDisabled(editor, 'table')}
        label={t('auto.components.editor.rich.markdown.slash.commands.19ea597868', 'Table')}
        onClick={() => runToolbarSlashCommand(editor, 'table')}
      >
        <Table2 className="size-3.5" />
      </RichMarkdownToolbarButton>
      <RichMarkdownInsertMenu editor={editor} inTable={inTable} />
    </div>
  )
}
