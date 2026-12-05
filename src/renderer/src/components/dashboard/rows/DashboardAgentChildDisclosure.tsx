import React, { useCallback } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

type Props = {
  childAgentCount?: number
  childAgentsExpanded: boolean
  onToggleChildAgents?: () => void
  timestamp?: React.ReactNode
}

export function DashboardAgentChildDisclosure({
  childAgentCount,
  childAgentsExpanded,
  onToggleChildAgents,
  timestamp
}: Props) {
  const t = useTranslate()
  const hasChildDisclosure =
    typeof childAgentCount === 'number' &&
    childAgentCount > 0 &&
    typeof onToggleChildAgents === 'function'
  const handleToggleChildren = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.preventDefault()
      e.stopPropagation()
      onToggleChildAgents?.()
    },
    [onToggleChildAgents]
  )
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    keepPaneFocusPressProps.onMouseDown(e)
    e.stopPropagation()
  }, [])
  const stopKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.stopPropagation()
    }
  }, [])

  if (!hasChildDisclosure) {
    return null
  }

  return (
    <span
      className="agent-child-disclosure relative inline-grid min-w-5 shrink-0 items-center justify-items-end"
      data-expanded={childAgentsExpanded}
    >
      <span
        className="agent-child-disclosure-time col-start-1 row-start-1 pointer-events-none flex"
        aria-hidden
      >
        {timestamp}
      </span>
      {/* Why: align the 12px icon with adjacent row icons while keeping its 24px hit target. */}
      <Button
        variant="ghost"
        size="icon-xs"
        type="button"
        {...keepPaneFocusPressProps}
        onClick={handleToggleChildren}
        onMouseDown={handleMouseDown}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={stopKeyDown}
        data-agent-child-disclosure-button=""
        className="col-start-1 row-start-1 -mr-1.5"
        aria-label={
          childAgentsExpanded
            ? t(
                'auto.components.dashboard.DashboardAgentChildDisclosure.hideChildAgents',
                'Hide {{count}} child agents',
                { count: childAgentCount, defaultValue_one: 'Hide {{count}} child agent' }
              )
            : t(
                'auto.components.dashboard.DashboardAgentChildDisclosure.showChildAgents',
                'Show {{count}} child agents',
                { count: childAgentCount, defaultValue_one: 'Show {{count}} child agent' }
              )
        }
        aria-expanded={childAgentsExpanded}
      >
        <ChevronDown
          className={cn(
            'size-3 transition-transform duration-150',
            !childAgentsExpanded && '-rotate-90'
          )}
          aria-hidden
        />
      </Button>
    </span>
  )
}
