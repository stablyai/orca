import { ArrowUpToLine, Copy, Loader2, Pencil, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { cn } from '@/lib/class-names'
import type { Translate } from '@/i18n/use-translate'
import type { TerminalPromptQueueItem } from '../../../../../shared/terminal/prompt-queue/terminal-prompt-queue-contract'
import { promptQueueUncertainCause } from './prompt-queue-copy'

export function QueueRow({
  t,
  index,
  item,
  isFirstPending,
  editing,
  editLocked,
  editRef,
  onRemove,
  onEdit,
  onMoveToFront,
  onResolve,
  onEditText,
  onFinishEdit
}: {
  t: Translate
  index: number
  item: TerminalPromptQueueItem
  isFirstPending: boolean
  editing: { itemId: string; text: string } | null
  editLocked: boolean
  editRef: React.RefObject<HTMLTextAreaElement | null>
  onRemove: () => void
  onEdit: () => void
  onMoveToFront: () => void
  onResolve: (outcome: 'sent' | 'not-sent') => void
  onEditText: (text: string) => void
  onFinishEdit: (save: boolean) => void
}): React.JSX.Element {
  if (editing) {
    return (
      <li className="flex flex-col gap-1 py-1">
        <ImeTextarea
          ref={editRef}
          rows={2}
          value={editing.text}
          aria-label={t('terminal.promptQueue.editLabel', 'Edit queued prompt')}
          className="field-sizing-content max-h-32 min-h-12 resize-none rounded-md border border-input bg-transparent px-2 py-1.5 font-mono text-xs outline-none focus-visible:border-ring"
          onChange={(event) => onEditText(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.altKey &&
              !event.metaKey &&
              !event.ctrlKey
            ) {
              event.preventDefault()
              if (!event.repeat && editing.text.trim()) {
                onFinishEdit(true)
              }
            }
          }}
        />
        <div className="flex justify-end gap-1">
          <Button type="button" variant="ghost" size="xs" onClick={() => onFinishEdit(false)}>
            {t('terminal.promptQueue.cancelEdit', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            disabled={!editing.text.trim()}
            onClick={() => onFinishEdit(true)}
          >
            {t('terminal.promptQueue.saveEdit', 'Save')}
          </Button>
        </div>
      </li>
    )
  }
  const muted = item.state === 'orphaned'
  return (
    <li className="group flex items-start gap-2 py-1 text-xs">
      <span className="w-4 shrink-0 pt-0.5 text-right tabular-nums text-muted-foreground">
        {index + 1}
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <p
          className={cn(
            'line-clamp-3 font-mono break-words whitespace-pre-wrap',
            muted && 'text-muted-foreground'
          )}
        >
          {item.text}
        </p>
        {item.state === 'uncertain' ? (
          <p className="text-muted-foreground">
            {promptQueueUncertainCause(t, item.uncertainCause)}
          </p>
        ) : null}
      </div>
      <RowActions
        t={t}
        item={item}
        isFirstPending={isFirstPending}
        editLocked={editLocked}
        onRemove={onRemove}
        onEdit={onEdit}
        onMoveToFront={onMoveToFront}
        onResolve={onResolve}
      />
    </li>
  )
}

function RowActions({
  t,
  item,
  isFirstPending,
  editLocked,
  onRemove,
  onEdit,
  onMoveToFront,
  onResolve
}: {
  t: Translate
  item: TerminalPromptQueueItem
  isFirstPending: boolean
  editLocked: boolean
  onRemove: () => void
  onEdit: () => void
  onMoveToFront: () => void
  onResolve: (outcome: 'sent' | 'not-sent') => void
}): React.JSX.Element {
  switch (item.state) {
    case 'sending':
      return (
        <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
          <Loader2 className="size-3 animate-spin" aria-hidden="true" />
          {t('terminal.promptQueue.sending', 'Sending')}
        </span>
      )
    case 'running':
      return (
        <span className="shrink-0 text-muted-foreground">
          {t('terminal.promptQueue.running', 'Sent · running')}
        </span>
      )
    case 'uncertain':
      return (
        <span className="flex shrink-0 gap-1">
          <Button type="button" variant="outline" size="xs" onClick={() => onResolve('sent')}>
            {t('terminal.promptQueue.resolveSent', 'Sent, remove')}
          </Button>
          <Button type="button" variant="outline" size="xs" onClick={() => onResolve('not-sent')}>
            {t('terminal.promptQueue.resolveNotSent', 'Not sent, requeue')}
          </Button>
        </span>
      )
    case 'orphaned':
      return (
        <span className="flex shrink-0 gap-0.5">
          <RowIconButton
            label={t('terminal.promptQueue.copy', 'Copy')}
            onClick={() => void navigator.clipboard.writeText(item.text).catch(() => {})}
          >
            <Copy aria-hidden="true" />
          </RowIconButton>
          <RowIconButton label={t('terminal.promptQueue.delete', 'Delete')} onClick={onRemove}>
            <Trash2 aria-hidden="true" />
          </RowIconButton>
        </span>
      )
    case 'pending':
      return (
        <span className="flex shrink-0 gap-0.5">
          <RowIconButton
            label={t('terminal.promptQueue.delete', 'Delete')}
            disabled={editLocked}
            onClick={onRemove}
          >
            <Trash2 aria-hidden="true" />
          </RowIconButton>
          <RowIconButton
            label={t('terminal.promptQueue.edit', 'Edit')}
            disabled={editLocked}
            onClick={onEdit}
          >
            <Pencil aria-hidden="true" />
          </RowIconButton>
          <RowIconButton
            label={t('terminal.promptQueue.moveToFront', 'Move to front')}
            disabled={editLocked || isFirstPending}
            onClick={onMoveToFront}
          >
            <ArrowUpToLine aria-hidden="true" />
          </RowIconButton>
        </span>
      )
  }
}

function RowIconButton({
  label,
  disabled,
  onClick,
  children
}: {
  label: string
  disabled?: boolean
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
