import { createContext, useContext } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { NativeChatPendingIcon } from '@/components/native-chat/queue/NativeChatPendingIcon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

/** Why this person can't edit, move or delete what waits in this chat; sending it stays. */
export const QueuedMessagesBlockedReason = createContext<string | null>(null)

/** Hidden until the row is hovered, holds keyboard focus, or (touch only) was tapped; hidden tools never take a tap. */
export const QUEUED_ROW_REVEAL =
  'pointer-events-none opacity-0 group-hover/queued:pointer-events-auto group-hover/queued:opacity-100 group-has-[:focus-visible]/queued:pointer-events-auto group-has-[:focus-visible]/queued:opacity-100 [@media(hover:none)]:group-focus-within/queued:pointer-events-auto [@media(hover:none)]:group-focus-within/queued:opacity-100'

/** At the smallest chat text size `--spacing` shrinks a size-6 button to about 20.6px. The row's targets sit
 * flush, so each keeps a 24px floor: an undersized target would touch its neighbor. Buttons spell it out,
 * since their classes must be static strings. */
export const QUEUED_ROW_TARGET = 'min-h-[24px] min-w-[24px]'

/** The space an icon button leaves beside its size-3.5 glyph (5px at the default size). Set on the tool row
 * so the image count and Steer pad their glyphs by it too, keeping every gap alike at any text size. */
export const QUEUED_ROW_INSET_VAR =
  '[--queued-row-inset:calc((max(24px,var(--spacing)*6)-var(--spacing)*3.5)/2)]'

/** The text fades out under the revealed tools, one 24px button and its 1px seam each, so the row reserves no
 * space for them at rest. */
export function queuedRowToolsMask(toolCount: number): string {
  return `linear-gradient(to left, transparent ${toolCount * 25}px, #000 ${toolCount * 25 + 16}px)`
}

/** The variables a card's text reads to fade under its revealed tools, or to stop short of them when expanded. */
export function queuedRowToolsStyle(toolCount: 1 | 2): React.CSSProperties & {
  '--queued-tools-mask': string
  '--queued-tools-width': string
} {
  return {
    '--queued-tools-mask': queuedRowToolsMask(toolCount),
    '--queued-tools-width':
      toolCount === 1
        ? 'max(24px, calc(var(--spacing) * 6))'
        : 'calc(max(24px, calc(var(--spacing) * 6)) + max(24px, calc(var(--spacing) * 6)) + 1px)'
  }
}

/** Edit and Delete, floated over the end of a queued card's text; shown while acting, so a pressed tool never vanishes. */
export function QueuedMessageRowTools({
  busy,
  deleting,
  editDisabled,
  onEdit,
  onDelete
}: {
  busy: boolean
  deleting: boolean
  editDisabled: boolean
  /** Absent when this card cannot be edited. */
  onEdit: (() => void) | undefined
  onDelete: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const blockedReason = useContext(QueuedMessagesBlockedReason)
  return (
    <div
      className={cn(
        'absolute inset-y-0 right-[calc(100%+1px)] flex items-center gap-px transition-opacity motion-reduce:transition-none',
        !busy && QUEUED_ROW_REVEAL
      )}
    >
      {onEdit ? (
        <QueuedMessageRowTool
          label={t('components.native-chat.queuedMessages.editMessage', 'Edit message')}
          disabled={busy || editDisabled}
          blockedReason={blockedReason}
          onClick={onEdit}
        >
          <Pencil className="size-3.5" />
        </QueuedMessageRowTool>
      ) : null}
      <QueuedMessageRowTool
        label={t('components.native-chat.queuedMessages.delete', 'Delete')}
        disabled={busy}
        blockedReason={blockedReason}
        onClick={onDelete}
      >
        <NativeChatPendingIcon pending={deleting} className="size-3.5">
          <Trash2 className="size-3.5" />
        </NativeChatPendingIcon>
      </QueuedMessageRowTool>
    </div>
  )
}

export function QueuedMessageRowTool({
  label,
  disabled,
  blockedReason,
  onClick,
  children
}: {
  label: string
  disabled: boolean
  blockedReason?: string | null
  onClick: (() => void) | undefined
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="min-h-[24px] min-w-[24px]"
          aria-label={label}
          disabled={disabled}
          aria-disabled={blockedReason ? true : undefined}
          onClick={blockedReason ? undefined : onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {blockedReason ?? label}
      </TooltipContent>
    </Tooltip>
  )
}
