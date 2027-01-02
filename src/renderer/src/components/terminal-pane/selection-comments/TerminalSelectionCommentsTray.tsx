import { useState } from 'react'
import { ChevronDown, ChevronUp, MessageSquare, Pencil, Send, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { TerminalSelectionComment } from './terminal-selection-comment-model'

type TerminalSelectionCommentsTrayProps = {
  comments: readonly TerminalSelectionComment[]
  submitting: boolean
  waitingOnPromptOrPermission: boolean
  onEditComment: (commentId: string) => void
  onDeleteComment: (commentId: string) => void
  onSendComments: () => void
}

export function TerminalSelectionCommentsTray({
  comments,
  submitting,
  waitingOnPromptOrPermission,
  onEditComment,
  onDeleteComment,
  onSendComments
}: TerminalSelectionCommentsTrayProps): React.JSX.Element | null {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)

  if (comments.length === 0) {
    return null
  }

  const countLabel =
    comments.length === 1
      ? t('components.terminalSelectionComments.pendingCountOne', '1 pending comment')
      : t('components.terminalSelectionComments.pendingCountMany', '{{count}} pending comments', {
          count: comments.length
        })
  const editLabel = t('components.terminalSelectionComments.editComment', 'Edit comment')
  const deleteLabel = t('components.terminalSelectionComments.deleteComment', 'Delete comment')
  const sendDisabled = submitting || waitingOnPromptOrPermission

  return (
    <div
      data-terminal-selection-comments-ui=""
      className="pointer-events-none absolute right-4 bottom-2 z-30 flex max-w-[calc(100%-2rem)] flex-col items-end gap-1.5"
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
    >
      {expanded ? (
        <div className="pointer-events-auto w-80 max-w-full rounded-lg border border-border bg-popover p-2 text-popover-foreground shadow-floating">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-2xs font-medium text-muted-foreground">
              {t('components.terminalSelectionComments.pendingHeader', 'Pending comments')}
            </span>
            {waitingOnPromptOrPermission ? (
              <span className="text-3xs text-muted-foreground">
                {t(
                  'components.terminalSelectionComments.waitingPermissionHint',
                  'Paused during prompt'
                )}
              </span>
            ) : null}
          </div>
          <div className="scrollbar-sleek max-h-52 space-y-1.5 overflow-y-auto pr-0.5">
            {comments.map((item, index) => (
              <div
                key={item.id}
                className="rounded-md border border-border bg-card p-1.5 text-card-foreground"
              >
                <div className="flex items-start justify-between gap-1">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div
                      className="truncate font-mono text-2xs text-muted-foreground"
                      title={item.quote}
                    >
                      {`${index + 1}. ${item.quote.replace(/\s+/g, ' ').trim()}`}
                    </div>
                    <div className="whitespace-pre-wrap break-words text-xs">{item.comment}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={editLabel}
                          onClick={() => onEditComment(item.id)}
                        >
                          <Pencil className="size-3" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="top" sideOffset={4}>
                        {editLabel}
                      </TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={deleteLabel}
                          onClick={() => onDeleteComment(item.id)}
                        >
                          <Trash2 className="size-3" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="top" sideOffset={4}>
                        {deleteLabel}
                      </TooltipContent>
                    </Tooltip>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="pointer-events-auto flex items-center gap-1 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-floating">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          <MessageSquare className="size-3.5" />
          <span className="tabular-nums">{countLabel}</span>
          {expanded ? <ChevronDown className="size-3" /> : <ChevronUp className="size-3" />}
        </Button>
        <Button
          type="button"
          variant="default"
          size="xs"
          disabled={sendDisabled}
          onClick={onSendComments}
        >
          <Send className="size-3" />
          {t('components.terminalSelectionComments.sendAction', 'Send')}
        </Button>
      </div>
    </div>
  )
}
