import { memo, useMemo, useState } from 'react'
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react'
import { closeHistory } from '@tiptap/pm/history'
import { Slice } from '@tiptap/pm/model'
import { Pencil, X } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { toLfPastedText } from '@/lib/clipboard/clipboard-line-endings'
import {
  countNativeChatPasteLines,
  nativeChatPastedTextCardTitle
} from '#shared/native-chat/input/composer/native-chat-pasted-text-card'
import { promptTextContent } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import {
  mayHideCharacters,
  stripHiddenPromptCharacters,
  textAround
} from '#shared/text/prompt-hidden-characters'
import { reportNativeChatHiddenCharacters } from '../controls/native-chat-hidden-characters'
import {
  useNativeChatPastedTextScope,
  useNativeChatPromptDisabled
} from './native-chat-pasted-text-state'
import { NativeChatPastedTextEditDialog } from './NativeChatPastedTextEditDialog'

type CardProps = {
  text: string
  disabled?: boolean
  selected?: boolean
  onUpdate: (nextText: string) => void
  onRemove: () => void
  onMoveToMessage?: (nextText: string) => void
}

export const NativeChatPastedTextCard = memo(function NativeChatPastedTextCard({
  text,
  disabled = false,
  selected = false,
  onUpdate,
  onRemove,
  onMoveToMessage
}: CardProps): React.JSX.Element {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const fallbackTitle = t('components.native-chat.composer.pastedTextLabel', 'Pasted text')
  const { title, lineCount } = useMemo(
    () => ({
      title: nativeChatPastedTextCardTitle(text),
      lineCount: countNativeChatPasteLines(text)
    }),
    [text]
  )
  const displayTitle = title || fallbackTitle
  const subtitle =
    lineCount === 1
      ? t('components.native-chat.composer.pastedTextCardSubtitleOne', 'Pasted · 1 line')
      : t('components.native-chat.composer.pastedTextCardSubtitle', 'Pasted · {{count}} lines', {
          count: lineCount
        })
  const editLabel = t('components.native-chat.composer.editPastedText', 'Edit pasted text')
  const removeLabel = t('components.native-chat.composer.removePastedText', 'Remove pasted text')

  return (
    <span
      data-composer-pasted-text=""
      className="group/pasted relative inline-flex h-14 max-w-56 min-w-44 shrink-0 align-middle select-none"
    >
      <button
        type="button"
        disabled={disabled}
        onClick={() => setEditing(true)}
        aria-label={`${displayTitle} — ${subtitle}`}
        title={displayTitle}
        className={cn(
          'flex h-full w-full flex-col justify-center gap-0.5 rounded-md border border-border bg-card px-2.5 text-left shadow-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50',
          selected && 'ring-2 ring-ring'
        )}
      >
        <span className="w-full truncate pr-7 text-xs font-medium text-foreground">
          {displayTitle}
        </span>
        <span className="w-full truncate text-2xs text-muted-foreground tabular-nums">
          {subtitle}
        </span>
      </button>
      {!disabled ? (
        <span className="absolute -right-1.5 -top-1.5 flex items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => setEditing(true)}
                aria-label={editLabel}
                className="flex size-4.5 items-center justify-center rounded-full border border-border bg-chat-canvas text-muted-foreground shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Pencil className="size-2.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {editLabel}
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={onRemove}
                aria-label={removeLabel}
                className="flex size-4.5 items-center justify-center rounded-full border border-border bg-chat-canvas text-muted-foreground shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="size-3" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {removeLabel}
            </TooltipContent>
          </Tooltip>
        </span>
      ) : null}
      {editing ? (
        <NativeChatPastedTextEditDialog
          text={text}
          disabled={disabled}
          onClose={() => setEditing(false)}
          onSave={onUpdate}
          onMoveToMessage={onMoveToMessage}
        />
      ) : null}
    </span>
  )
})

export function NativeChatPastedTextCardPill({
  node,
  selected,
  getPos,
  editor,
  deleteNode
}: NodeViewProps): React.JSX.Element {
  const scopeKey = useNativeChatPastedTextScope()
  const disabled = useNativeChatPromptDisabled()
  const text = String(node.attrs.text ?? '')

  const sanitizeCardText = (nextText: string, pos: number): string => {
    const normalized = toLfPastedText(nextText)
    if (normalized === text) {
      return normalized
    }
    const { doc } = editor.state
    const context = mayHideCharacters(normalized)
      ? (() => {
          const before = doc.textBetween(0, pos, '\n')
          const after = doc.textBetween(pos + node.nodeSize, doc.content.size, '\n')
          return textAround(`${before}${after}`, before.length, before.length)
        })()
      : undefined
    const { text: cleaned, removed } = stripHiddenPromptCharacters(normalized, context)
    reportNativeChatHiddenCharacters(scopeKey || undefined, removed)
    return cleaned
  }

  const handleUpdate = (nextText: string): void => {
    if (disabled || !editor.isEditable) {
      return
    }
    const pos = getPos()
    if (typeof pos !== 'number') {
      return
    }
    const cleaned = sanitizeCardText(nextText, pos)
    if (cleaned.trim() === '') {
      deleteNode()
      editor.commands.focus()
      return
    }
    editor.view.dispatch(closeHistory(editor.state.tr))
    editor.view.dispatch(
      editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, text: cleaned })
    )
    editor.view.dispatch(closeHistory(editor.state.tr))
    editor.commands.focus()
  }

  const handleMoveToMessage = (nextText: string): void => {
    if (disabled || !editor.isEditable) {
      return
    }
    const pos = getPos()
    if (typeof pos !== 'number') {
      return
    }
    const cleaned = sanitizeCardText(nextText, pos)
    if (cleaned === '') {
      deleteNode()
      editor.commands.focus()
      return
    }
    const content = editor.schema.nodeFromJSON(promptTextContent(cleaned))
    editor.view.dispatch(closeHistory(editor.state.tr))
    editor.view.dispatch(
      editor.state.tr
        .replaceRange(pos, pos + node.nodeSize, new Slice(content.content, 1, 1))
        .scrollIntoView()
    )
    editor.view.dispatch(closeHistory(editor.state.tr))
    editor.commands.focus()
  }

  const handleRemove = (): void => {
    if (disabled || !editor.isEditable) {
      return
    }
    deleteNode()
    editor.commands.focus()
  }

  return (
    <NodeViewWrapper
      as="span"
      className="my-1 mr-1.5 inline-flex max-w-full align-middle"
      contentEditable={false}
      onMouseDownCapture={(event: React.MouseEvent) => event.stopPropagation()}
    >
      <NativeChatPastedTextCard
        text={text}
        disabled={disabled}
        selected={selected}
        onUpdate={handleUpdate}
        onRemove={handleRemove}
        onMoveToMessage={handleMoveToMessage}
      />
    </NodeViewWrapper>
  )
}
