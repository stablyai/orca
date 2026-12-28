import React from 'react'
import { AlertCircle } from 'lucide-react'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import {
  useHostScopedWorktreeActivityStatuses,
  worktreeActivityKey
} from '@/components/sidebar/workspace-card/activity/use-worktree-activity-statuses'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import type { LineageChildRef } from '#shared/sidebar-list/row-types'
import {
  handleRepoHeaderActionPointerDown,
  stopRepoHeaderKeyboardToggle
} from './header-event-guards'
import { useUnreadWorktreeRefs } from './use-unread-worktree-refs'

/** How many workspaces a collapsed project group hides that need the user, failed, are unread or are working.
 *  Each count opens the group at one of its workspaces. */
export function CollapsedGroupAgentStatus({
  worktreeRefs
}: {
  worktreeRefs: readonly LineageChildRef[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const statuses = useHostScopedWorktreeActivityStatuses(worktreeRefs)
  const unreadRefs = new Set(useUnreadWorktreeRefs(worktreeRefs))
  const needsYou: LineageChildRef[] = []
  const failed: LineageChildRef[] = []
  const unread: LineageChildRef[] = []
  const working: LineageChildRef[] = []
  for (const ref of worktreeRefs) {
    const status = statuses.get(worktreeActivityKey(ref))
    if (status === 'permission') {
      needsYou.push(ref)
    } else if (status === 'failed') {
      failed.push(ref)
    } else {
      if (unreadRefs.has(ref)) {
        unread.push(ref)
      }
      if (status === 'working' || status === 'monitoring') {
        working.push(ref)
      }
    }
  }
  const parts = [
    {
      kind: 'needs-you',
      refs: needsYou,
      label: t('sidebar.windowMarker.aggregateNeedsYou', '{{count}} needs you', {
        count: needsYou.length
      }),
      className: 'text-agent-question-text',
      icon: <AgentQuestionIcon className="size-3 shrink-0" />
    },
    {
      kind: 'failed',
      refs: failed,
      label: t('sidebar.windowMarker.aggregateFailed', '{{count}} failed', {
        count: failed.length
      }),
      className: 'text-destructive',
      icon: <AlertCircle className="size-3 shrink-0" aria-hidden="true" />
    },
    {
      kind: 'unread',
      refs: unread,
      label: t(
        'auto.components.activity.ActivityTitlebarControls.unreadCount',
        '{{count}} unread',
        {
          count: unread.length,
          defaultValue_one: '{{count}} unread'
        }
      ),
      className: 'text-unread',
      icon: <span className="size-1.5 shrink-0 rounded-full bg-unread" />
    },
    {
      kind: 'working',
      refs: working,
      label: t('sidebar.windowMarker.aggregateWorking', '{{count}} working', {
        count: working.length
      }),
      className: 'text-agent-working-text',
      icon: <AgentWorkingSpinner size={10} />
    }
  ].filter((part) => part.refs.length > 0)
  if (parts.length === 0) {
    return null
  }
  const jumpLabel = t(
    'auto.components.activity.ActivityPrototypePage.4616ea39fd',
    'Jump to workspace'
  )
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5">
      {parts.map(({ kind, refs, label, className, icon }) => {
        const name = `${label} · ${jumpLabel}`
        return (
          <Tooltip key={kind}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={name}
                className={cn(
                  'inline-flex h-5 cursor-pointer items-center gap-0.5 rounded-md px-1 text-3xs font-medium leading-none tabular-nums transition-colors hover:bg-accent/70',
                  className
                )}
                data-repo-header-action=""
                data-collapsed-group-status={kind}
                onClick={(event) => {
                  event.stopPropagation()
                  appStoreActions.revealWorktreeInSidebar(refs[0].id, {
                    executionHostId: refs[0].hostId,
                    highlight: true
                  })
                }}
                onKeyDown={stopRepoHeaderKeyboardToggle}
                onPointerDown={handleRepoHeaderActionPointerDown}
              >
                {icon}
                {refs.length}
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {name}
            </TooltipContent>
          </Tooltip>
        )
      })}
    </span>
  )
}
