import { MessageSquare } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { VisibleCommentMarker } from './terminal-selection-comment-geometry'

type TerminalSelectionCommentMarkersProps = {
  markers: readonly VisibleCommentMarker[]
  commentIndexById: ReadonlyMap<string, number>
  activeEditCommentId: string | null
  onEditComment: (commentId: string) => void
}

export function TerminalSelectionCommentMarkers({
  markers,
  commentIndexById,
  activeEditCommentId,
  onEditComment
}: TerminalSelectionCommentMarkersProps): React.JSX.Element | null {
  const t = useTranslate()
  if (markers.length === 0) {
    return null
  }
  return (
    <div
      data-terminal-selection-comments-ui=""
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
    >
      {markers.map((marker) => {
        const index = commentIndexById.get(marker.comment.id) ?? 1
        const isEditing = activeEditCommentId === marker.comment.id
        const ariaLabel = t(
          'components.terminalSelectionComments.markerAriaLabel',
          'Edit comment {{index}}: {{comment}}',
          { index, comment: marker.comment.comment }
        )
        return (
          <div
            key={marker.comment.id}
            className="pointer-events-none absolute right-2.5 flex items-start gap-1"
            style={{ top: marker.top, height: marker.height }}
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={ariaLabel}
                  aria-pressed={isEditing}
                  className={
                    isEditing
                      ? 'pointer-events-auto inline-flex h-5 items-center gap-0.5 rounded-full border border-ring bg-accent px-1.5 text-3xs font-medium text-accent-foreground shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring'
                      : 'pointer-events-auto inline-flex h-5 items-center gap-0.5 rounded-full border border-border bg-popover px-1.5 text-3xs font-medium text-popover-foreground shadow-xs outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring'
                  }
                  onPointerDown={(event) => event.stopPropagation()}
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation()
                    onEditComment(marker.comment.id)
                  }}
                >
                  <MessageSquare className="size-3" />
                  <span className="tabular-nums">{index}</span>
                </button>
              </TooltipTrigger>
              <TooltipContent side="left" sideOffset={4}>
                <div className="max-w-60 space-y-0.5">
                  <div className="truncate font-mono text-2xs opacity-80">
                    {marker.comment.quote.replace(/\s+/g, ' ').trim()}
                  </div>
                  <div className="line-clamp-3 text-xs">{marker.comment.comment}</div>
                </div>
              </TooltipContent>
            </Tooltip>
            <span className="h-full w-0.5 shrink-0 rounded-full bg-ring" aria-hidden="true" />
          </div>
        )
      })}
    </div>
  )
}
