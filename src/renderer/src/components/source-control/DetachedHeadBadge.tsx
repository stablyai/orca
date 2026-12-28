import React from 'react'
import { GitCommitHorizontal } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { detachedHeadLabel, detachedHeadTooltip } from './detached-head-labels'
import { cn } from '@/lib/class-names'
import type { WorktreeGitIdentityDisplay } from '../../../../shared/worktree/row-display/git-identity-display'

type DetachedHeadDisplay = Extract<WorktreeGitIdentityDisplay, { kind: 'detached' }>

type DetachedHeadBadgeProps = {
  display: DetachedHeadDisplay
  label?: 'sidebar' | 'source-control'
  side?: React.ComponentProps<typeof TooltipContent>['side']
  className?: string
  tabIndex?: number
}

export function DetachedHeadBadge({
  display,
  label = 'source-control',
  side = 'right',
  className,
  tabIndex
}: DetachedHeadBadgeProps): React.JSX.Element {
  const t = useTranslate()
  const visibleLabel = detachedHeadLabel(t, display.shortHead, label)
  const tooltip = detachedHeadTooltip(t, display.shortHead)

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant="outline"
          aria-label={tooltip}
          tabIndex={tabIndex}
          className={cn(
            'h-[18px] shrink-0 gap-1 rounded px-1.5 text-[10px] font-medium leading-none',
            'border-[color:color-mix(in_srgb,var(--git-decoration-modified)_30%,transparent)] bg-[color:color-mix(in_srgb,var(--git-decoration-modified)_8%,transparent)] text-[color:var(--git-decoration-modified)]',
            className
          )}
        >
          <GitCommitHorizontal className="size-2.5" />
          <span className="min-w-0 truncate">{visibleLabel}</span>
        </Badge>
      </TooltipTrigger>
      <TooltipContent side={side} sideOffset={8}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}
