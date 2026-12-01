import { useId, type MouseEventHandler } from 'react'
import { ChevronDown, Workflow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import type { WorktreeStatus } from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import { cn } from '@/lib/class-names'
import StatusIndicator from '../surface/StatusIndicator'
import { WorkspaceBrailleSpinner } from '../surface/WorkspaceBrailleSpinner'
import { useWorktreeActivityStatuses } from '../activity/use-worktree-activity-statuses'

const EMPTY_CHILD_IDS: readonly string[] = []
const STATUS_ORDER: readonly WorktreeStatus[] = [
  'permission',
  'failed',
  'working',
  'monitoring',
  'unconfirmed',
  'interrupted'
]

export function WorktreeLineageToggle({
  childWorktreeIds = EMPTY_CHILD_IDS,
  collapsed,
  ariaLabel,
  label,
  count,
  inline = false,
  onToggle
}: {
  childWorktreeIds?: readonly string[]
  collapsed: boolean
  ariaLabel: string
  label: string
  count: number
  inline?: boolean
  onToggle?: MouseEventHandler<HTMLButtonElement>
}) {
  const t = useTranslate()
  const descriptionId = useId()
  const statuses = useWorktreeActivityStatuses(childWorktreeIds)
  const counts = new Map<WorktreeStatus, number>()
  for (const status of statuses.values()) {
    counts.set(status, (counts.get(status) ?? 0) + 1)
  }
  const summary = STATUS_ORDER.filter((status) => counts.has(status))
  const description = summary
    .map((status) => `${counts.get(status)} ${getWorktreeStatusLabel(status)}`)
    .join(', ')

  return (
    <div
      className={cn(
        inline
          ? 'relative inline-flex min-w-0 shrink-0 items-center'
          : '@container relative mt-1 flex min-w-0 justify-start'
      )}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant={inline ? 'secondary' : 'outline'}
            size="chip"
            className="relative z-10 h-auto min-h-4 max-w-full"
            aria-label={ariaLabel}
            aria-describedby={description ? descriptionId : undefined}
            aria-expanded={!collapsed}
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
                      className={cn(
                        'tabular-nums',
                        summary.length > 0 && 'hidden @min-[13rem]:inline'
                      )}
                    >
                      {label}
                    </span>
                    {summary.length > 0 ? (
                      <span className="tabular-nums @min-[13rem]:hidden">{count}</span>
                    ) : null}
                  </>
                )}
              </span>
              <span className="inline-flex min-w-0 max-w-full items-center gap-0.5">
                {summary.length > 0 && (!inline || collapsed) ? (
                  <span className="inline-flex min-w-0 flex-wrap items-center gap-0.5 border-l border-border pl-1 text-muted-foreground @max-[13rem]:pl-0.5">
                    {summary.map((status) => (
                      <span
                        key={status}
                        className="inline-flex shrink-0 items-center gap-0.5 tabular-nums @max-[13rem]:gap-0"
                        data-child-worktree-status={status}
                        aria-hidden="true"
                      >
                        {inline && status === 'working' ? (
                          <WorkspaceBrailleSpinner size="xs" />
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
        </TooltipTrigger>
        {/* One line: the children's states when any runs or waits, else what a click does. */}
        <TooltipContent side="right" sideOffset={8}>
          {description ||
            (collapsed
              ? t('auto.components.sidebar.WorktreeCard.8cb634cda6', 'Show child workspaces')
              : t('auto.components.sidebar.WorktreeCard.57eaa61b55', 'Hide child workspaces'))}
        </TooltipContent>
      </Tooltip>
      {description ? (
        <span id={descriptionId} className="sr-only">
          {description}
        </span>
      ) : null}
    </div>
  )
}
