import React, { useCallback } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { useTranslate } from '@/i18n/use-translate'

/** Hides what the close button replaces on row hover/focus; pointer-events-none so its faded layer can't take the button's clicks. */
export const AGENT_ROW_CLOSE_COVERED =
  'pointer-events-none can-hover:group-hover/compact-agent-row:opacity-0 can-hover:group-focus-within/compact-agent-row:opacity-0 [@media(hover:none)]:opacity-0'

// Kept in layout while hidden so revealing it never moves the row's text or timestamp.
const REVEAL =
  'can-hover:opacity-0 can-hover:group-hover/compact-agent-row:opacity-100 can-hover:group-focus-within/compact-agent-row:opacity-100'

export function AgentRowCloseButton({
  name,
  onClose,
  className
}: {
  name: string
  onClose: () => void
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  // The row activates on click, mousedown and Enter; none of them may reach it from here.
  const handleMouseDown = useCallback((event: React.MouseEvent) => {
    keepPaneFocusPressProps.onMouseDown(event)
    event.stopPropagation()
  }, [])
  const handleKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.stopPropagation()
    }
  }, [])
  const handleClick = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    },
    [onClose]
  )
  return (
    <span className={cn('inline-flex shrink-0 transition-opacity', REVEAL, className)}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="sidebar-chip"
            size="icon-xs"
            {...keepPaneFocusPressProps}
            onMouseDown={handleMouseDown}
            onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={handleKeyDown}
            onClick={handleClick}
            data-agent-row-close-button=""
            aria-label={t('components.sidebar.agentRow.closeNamed', 'Close {{name}}', { name })}
          >
            <X aria-hidden />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={8}>
          {t('components.sidebar.agentRow.close', 'Close')}
        </TooltipContent>
      </Tooltip>
    </span>
  )
}
