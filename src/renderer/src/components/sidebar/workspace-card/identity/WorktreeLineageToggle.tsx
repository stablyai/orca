import { useCallback, useId, useMemo, type MouseEventHandler } from 'react'
import { ChevronDown, Workflow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import type { WorktreeStatus } from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import type { LineageChildRef } from '../../../../../../shared/sidebar-list/row-types'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import { handlePulseAnimationStart } from '@/components/ui/shared-animation-clock'
import StatusIndicator from '../surface/StatusIndicator'
import { useHostScopedWorktreeActivityStatuses } from '../activity/use-worktree-activity-statuses'
import { RepoBadgeMark } from '@/components/repo/RepoBadgeLabel'
import { resolveRepoHeaderColor } from '../../worktree-list/rows/project-header-color'
import { useLineageChildExternalRepos } from './lineage-child-external-repos'
import {
  identityIndicatorHoverHandlers,
  type IdentityBadgeProps
} from './worktree-card-header-items'

const EMPTY_CHILD_REFS: readonly LineageChildRef[] = []
const STATUS_ORDER: readonly WorktreeStatus[] = [
  'permission',
  'failed',
  'working',
  'monitoring',
  'unconfirmed',
  'interrupted'
]

export function WorktreeLineageToggle({
  childRefs = EMPTY_CHILD_REFS,
  collapsed,
  ariaLabel,
  label,
  count,
  inline = false,
  card,
  hasHoverDetails = false,
  onToggle,
  parentRepoId
}: {
  childRefs?: readonly LineageChildRef[]
  collapsed: boolean
  ariaLabel: string
  label: string
  count: number
  inline?: boolean
  card?: IdentityBadgeProps['card']
  hasHoverDetails?: boolean
  onToggle?: MouseEventHandler<HTMLButtonElement>
  /** Children in other projects show those projects' badges, so a cross-project child reads at a glance. */
  parentRepoId?: string
}) {
  const t = useTranslate()
  const descriptionId = useId()
  const statuses = useHostScopedWorktreeActivityStatuses(childRefs)
  const childWorktreeIds = useMemo(() => childRefs.map((child) => child.id), [childRefs])
  const externalRepos = useLineageChildExternalRepos(childWorktreeIds, parentRepoId ?? '')
  const externalProjectsLabel =
    parentRepoId && externalRepos.length > 0
      ? t('auto.components.sidebar.WorktreeLineageToggle.alsoIn', 'Also in {{projects}}', {
          projects: externalRepos.map((repo) => repo.displayName).join(', ')
        })
      : null
  const counts = new Map<WorktreeStatus, number>()
  for (const status of statuses.values()) {
    counts.set(status, (counts.get(status) ?? 0) + 1)
  }
  const summary = STATUS_ORDER.filter((status) => counts.has(status))
  const description = summary
    .map((status) => `${counts.get(status)} ${getWorktreeStatusLabel(status)}`)
    .join(', ')
  const srDescription = [description, externalProjectsLabel].filter(Boolean).join('. ')
  const hover = inline && card ? identityIndicatorHoverHandlers({ card, hasHoverDetails }) : null
  const handlePointerDown = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    event.stopPropagation()
  }, [])
  const handleDoubleClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
  }, [])
  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.stopPropagation()
    }
  }, [])

  const button = (
    <Button
      type="button"
      variant={inline ? 'sidebar-chip-filled' : 'outline'}
      size={inline ? 'chip-padded' : 'chip'}
      // Why: only the inline line-2 chip owns its pointer/keys; the classic/v1 chip keeps
      // letting the card start a drag or take Enter as before.
      draggable={inline ? false : undefined}
      data-worktree-card-identity-indicator={inline ? '' : undefined}
      className="relative z-10 h-auto min-h-4 max-w-full"
      aria-label={ariaLabel}
      aria-describedby={srDescription ? descriptionId : undefined}
      aria-expanded={!collapsed}
      onPointerDown={inline ? handlePointerDown : undefined}
      onDoubleClick={inline ? handleDoubleClick : undefined}
      onKeyDown={inline ? handleKeyDown : undefined}
      onPointerEnter={hover?.onPointerEnter}
      onPointerLeave={hover?.onPointerLeave}
      onFocus={hover?.onFocus}
      onClick={onToggle}
    >
      <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-1 gap-y-0.5 py-px">
        <span className="inline-flex shrink-0 items-center gap-1">
          <Workflow className="size-2.5" />
          {inline ? (
            <span className="tabular-nums">{count}</span>
          ) : (
            <>
              <span
                className={cn('tabular-nums', summary.length > 0 && 'hidden @min-[13rem]:inline')}
              >
                {label}
              </span>
              {summary.length > 0 ? (
                <span className="tabular-nums @min-[13rem]:hidden">{count}</span>
              ) : null}
            </>
          )}
          {externalProjectsLabel ? (
            <span
              className="inline-flex shrink-0 items-center gap-0.5 pl-0.5"
              data-lineage-external-projects=""
              aria-hidden="true"
            >
              {externalRepos.map((repo) => (
                <RepoBadgeMark
                  key={repo.id}
                  color={resolveRepoHeaderColor(repo.badgeColor)}
                  className="size-2 rounded-[2px]"
                />
              ))}
            </span>
          ) : null}
        </span>
        <span className="inline-flex min-w-0 max-w-full items-center gap-0.5">
          {summary.length > 0 && (!inline || collapsed) ? (
            <span
              className={cn(
                'inline-flex min-w-0 flex-wrap items-center gap-0.5 border-l pl-1',
                inline
                  ? 'border-worktree-sidebar-foreground/15 text-worktree-sidebar-foreground/75'
                  : 'border-border text-muted-foreground @max-[13rem]:pl-0.5'
              )}
            >
              {summary.map((status) => (
                <span
                  key={status}
                  className={cn(
                    'inline-flex shrink-0 items-center gap-0.5 tabular-nums',
                    !inline && '@max-[13rem]:gap-0'
                  )}
                  data-child-worktree-status={status}
                  aria-hidden="true"
                >
                  {inline && status === 'working' ? (
                    <span className="inline-flex size-2.5 shrink-0 items-center justify-center">
                      <span
                        ref={observeOffscreenAnimation}
                        onAnimationStart={handlePulseAnimationStart}
                        className="block size-1.5 rounded-full bg-agent-working agent-working-pulse"
                      />
                    </span>
                  ) : (
                    <StatusIndicator status={status} showTooltip={false} />
                  )}
                  <span>{counts.get(status)}</span>
                </span>
              ))}
            </span>
          ) : null}
          <ChevronDown
            className={cn(
              'size-2.5 shrink-0 transition-transform motion-reduce:transition-none',
              collapsed && '-rotate-90'
            )}
          />
        </span>
      </span>
    </Button>
  )

  return (
    <div
      className={cn(
        inline
          ? 'relative inline-flex min-w-0 shrink-0 items-center'
          : '@container relative mt-1 flex min-w-0 justify-start'
      )}
    >
      {inline ? (
        button
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>{button}</TooltipTrigger>
          {/* One line: the children's states when any runs or waits, else what a click does. */}
          <TooltipContent side="right" sideOffset={8}>
            {description ||
              (collapsed
                ? t('auto.components.sidebar.WorktreeCard.8cb634cda6', 'Show child workspaces')
                : t('auto.components.sidebar.WorktreeCard.57eaa61b55', 'Hide child workspaces'))}
            {externalProjectsLabel ? <div>{externalProjectsLabel}</div> : null}
          </TooltipContent>
        </Tooltip>
      )}
      {srDescription ? (
        <span id={descriptionId} className="sr-only">
          {srDescription}
        </span>
      ) : null}
    </div>
  )
}
