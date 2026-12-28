import React from 'react'
import { ChevronRight, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import NoticeHostGlyph from '../rows/NoticeHostGlyph'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useTranslate } from '@/i18n/use-translate'

type NewExternalWorktreesInboxLineProps = {
  repoDisplayName: string
  /** Disambiguates checkouts when the project appears on multiple hosts. */
  hostContextLabel?: string
  hostContextHostId?: ExecutionHostId
  inboxCount: number
  pending: boolean
  error: string | null
  onReview?: () => void
  onSuppress?: () => void
  className?: string
}

export default function NewExternalWorktreesInboxLine({
  repoDisplayName,
  hostContextLabel,
  hostContextHostId,
  inboxCount,
  pending,
  error,
  onReview,
  onSuppress,
  className
}: NewExternalWorktreesInboxLineProps): React.JSX.Element | null {
  const t = useTranslate()
  const suppressLabel = t(
    'auto.components.sidebar.NewExternalWorktreesInboxLine.c3e8a1f4b2',
    "Don't show again"
  )
  // Accessible names need host labels to distinguish the same project on multiple hosts.
  const repoScopeLabel = hostContextLabel
    ? t(
        'auto.components.sidebar.NewExternalWorktreesInboxLine.6c07f3a91e',
        '{{value0}} on {{value1}}',
        { value0: repoDisplayName, value1: hostContextLabel }
      )
    : repoDisplayName
  const suppressAriaLabel = t(
    'auto.components.sidebar.NewExternalWorktreesInboxLine.9f2d4c8b17',
    'Hide external worktrees permanently for {{value0}}',
    { value0: repoScopeLabel }
  )
  // The count renders in its own badge; `count` still selects the noun's plural form.
  const countLabel = t(
    'auto.components.sidebar.NewExternalWorktreesInboxLine.hiddenWorktreesNoun',
    'hidden worktrees',
    { count: inboxCount, defaultValue_one: 'hidden worktree' }
  )
  const reviewAriaLabel = t(
    'auto.components.sidebar.NewExternalWorktreesInboxLine.reviewHiddenWorktrees',
    'Review {{count}} hidden worktrees in {{scope}}',
    {
      count: inboxCount,
      scope: repoScopeLabel,
      defaultValue_one: 'Review {{count}} hidden worktree in {{scope}}'
    }
  )

  if (inboxCount === 0) {
    return null
  }

  return (
    <section
      aria-busy={pending}
      className={cn('mx-1 my-0.5 ml-3 text-worktree-sidebar-foreground', className)}
    >
      <div className="group relative">
        <button
          type="button"
          disabled={pending || !onReview}
          aria-label={reviewAriaLabel}
          onClick={onReview}
          className={cn(
            'flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md border border-worktree-sidebar-border px-2 py-1.5',
            'text-[11px] leading-none text-muted-foreground transition-colors',
            'hover:bg-worktree-sidebar-accent hover:text-worktree-sidebar-accent-foreground',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-worktree-sidebar-ring',
            'disabled:pointer-events-none disabled:opacity-60'
          )}
        >
          <span className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full border border-border px-1.5 text-[10px] font-medium leading-none tabular-nums">
            {inboxCount}
          </span>
          <span className="min-w-0 flex-1 truncate text-left">{countLabel}</span>
          {hostContextLabel ? (
            <span className="inline-flex min-w-0 shrink items-center gap-1">
              {hostContextHostId ? (
                <NoticeHostGlyph
                  hostId={hostContextHostId}
                  hostLabel={hostContextLabel}
                  keyboardFocusable={false}
                />
              ) : null}
              <span className="min-w-0 truncate text-[10px] leading-none text-muted-foreground">
                {hostContextLabel}
              </span>
            </span>
          ) : null}
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'size-3 shrink-0',
              // Why: the chevron is a hover-only hint; at rest it keeps its width so the host label doesn't shift.
              'can-hover:opacity-0',
              // Suppress replaces this indicator on hover.
              onSuppress
                ? '[@media(hover:none)]:opacity-0'
                : 'can-hover:group-hover:opacity-100 can-hover:group-focus-within:opacity-100'
            )}
          />
        </button>
        {onSuppress ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={pending}
                aria-label={suppressAriaLabel}
                onClick={onSuppress}
                className="absolute right-1 top-1/2 -translate-y-1/2 text-muted-foreground hover:bg-worktree-sidebar-accent hover:text-worktree-sidebar-accent-foreground can-hover:pointer-events-none can-hover:opacity-0 can-hover:group-hover:pointer-events-auto can-hover:group-hover:opacity-100 can-hover:group-focus-within:pointer-events-auto can-hover:group-focus-within:opacity-100"
              >
                <X className="size-3" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {suppressLabel}
            </TooltipContent>
          </Tooltip>
        ) : null}
      </div>

      {error ? (
        <p className="px-1.5 pb-1 pt-0.5 text-[11px] leading-4 text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  )
}
