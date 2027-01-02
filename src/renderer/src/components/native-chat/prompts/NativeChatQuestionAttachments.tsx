import { FileText, Paperclip, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { basename } from '@/lib/path'
import { cn } from '@/lib/class-names'
import { isAgentInlineImagePath } from '#shared/native-chat/input/composer/agent-inline-image-types'
import { NativeChatImageAttachmentPreview } from '../attachments/chips/NativeChatImageAttachmentPreview'

export function NativeChatQuestionAttachButton({
  disabled,
  onAttach
}: {
  disabled: boolean
  onAttach: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('components.native-chat.question.attach', 'Attach files')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={label}
          disabled={disabled}
          onClick={onAttach}
          // As tall as one line of text, so it does not push the answer off center; the hit area stays 24px.
          className="-my-0.5 shrink-0"
        >
          <Paperclip className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/** The files on an answer: images as thumbnails, other files by name. Without `onRemove` they only show
 *  (an answered question's receipt). */
export function NativeChatQuestionAttachmentChips({
  files,
  hostEnvironmentId,
  onRemove,
  className
}: {
  files: readonly { id: string; name?: string; path: string | null; connectionId?: string }[]
  hostEnvironmentId?: string
  onRemove?: (id: string) => void
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  if (files.length === 0) {
    return null
  }
  return (
    <div className={cn('flex flex-wrap gap-2', className)} data-native-chat-answer-attachments>
      {files.map(({ id, name, path, connectionId }) => {
        const shownName = name ?? basename(path ?? '')
        if (path === null || isAgentInlineImagePath(path)) {
          return (
            <NativeChatImageAttachmentPreview
              key={id}
              attachment={
                path === null
                  ? { id, path: '', pending: true, pendingName: shownName }
                  : { id, path, ...(connectionId ? { connectionId } : {}) }
              }
              hostEnvironmentId={hostEnvironmentId}
              onRemove={onRemove}
            />
          )
        }
        return (
          <div key={id} className="relative h-14 max-w-48 shrink-0" title={path}>
            <div className="flex h-full items-center gap-2 rounded-md border border-border bg-chat-canvas px-2.5">
              <FileText className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate text-xs text-foreground">{shownName}</span>
            </div>
            {onRemove ? (
              <button
                type="button"
                onClick={() => onRemove(id)}
                aria-label={t(
                  'components.native-chat.composer.removeAttachment',
                  'Remove attachment'
                )}
                className="absolute -right-1.5 -top-1.5 flex size-4 items-center justify-center rounded-full border border-border bg-chat-canvas text-muted-foreground shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="size-3" />
              </button>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
