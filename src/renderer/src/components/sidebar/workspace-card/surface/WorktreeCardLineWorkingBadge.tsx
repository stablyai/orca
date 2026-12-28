import React from 'react'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { STATE_INDICATOR_TOOLTIP_DELAY_MS } from '@/components/agent/status/StateIndicatorTooltip'
import type { BotRowMark } from '@/components/bots/sidebar/rows/BotRowText'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { findRepoOfWorktree } from '@/store/repos/repo-host-identity'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type { TitleStatus } from './worktree-card-title-status'

type WorktreeLineMark = BotRowMark | 'monitoring' | 'page-prompt'

type WorktreeLineWorkingPlacement = 'project' | 'agent' | 'end' | null

/** A 1.5px gap cut around the 8px bottom-right corner spinner so row hover and selection show through. */
export const WORKTREE_LINE_ICON_WORKING_CUTOUT: React.CSSProperties = {
  maskImage:
    'radial-gradient(circle at calc(100% - 1px) calc(100% - 1px), transparent 5.5px, #000 6px)'
}

/** The most urgent state a one-line card speaks for, hidden agents and folded workers included. */
export function worktreeLineMark(status: TitleStatus | null): WorktreeLineMark | null {
  if (!status?.showStatus || status.offline || status.vmState) {
    return null
  }
  const claims = (kind: 'needs' | 'failed'): boolean =>
    status.ownAttention === kind || status.exceptions.some((exception) => exception.kind === kind)
  if (claims('needs')) {
    return 'permission'
  }
  if (claims('failed')) {
    return 'failed'
  }
  return status.pendingBrowserPrompt ? 'page-prompt' : status.liveWork
}

/** Shared lookup so the leading project badge, agent icon and end slot agree on whether a badge renders. */
export function useWorktreeLineProjectRepo(shown: boolean, worktree: Worktree): Repo | undefined {
  return useAppStoreKeyWhen(
    shown,
    'repos',
    (repos) => findRepoOfWorktree(repos, worktree),
    undefined
  )
}

/** Where a one-line card draws its live Working spinner: on the leading icon when one is shown,
 *  else in the end slot so hiding both icons never drops the running signal. */
export function worktreeLineWorkingPlacement({
  mark,
  statusShown,
  hasProjectBadge,
  hasAgentIcon
}: {
  mark: WorktreeLineMark | null
  statusShown: boolean
  hasProjectBadge: boolean
  hasAgentIcon: boolean
}): WorktreeLineWorkingPlacement {
  if (mark !== 'working' || !statusShown) {
    return null
  }
  if (hasProjectBadge) {
    return 'project'
  }
  if (hasAgentIcon) {
    return 'agent'
  }
  return 'end'
}

/** Corner working spinner for a one-line worker card's leading icon; pair with WORKTREE_LINE_ICON_WORKING_CUTOUT. */
export function WorktreeCardLineWorkingBadge(): React.JSX.Element {
  useUiLanguageRevision()
  const label = getWorktreeStatusLabel('working') || 'Working'
  return (
    <span
      data-worktree-card-status-slot=""
      className="absolute right-[1px] bottom-[1px] flex size-0 items-center justify-center"
    >
      <Tooltip delayDuration={STATE_INDICATOR_TOOLTIP_DELAY_MS}>
        <TooltipTrigger asChild>
          <span
            role="img"
            aria-label={label}
            className="flex size-2.5 shrink-0 items-center justify-center"
          >
            <AgentWorkingSpinner size={8} />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6} collisionPadding={8}>
          {label}
        </TooltipContent>
      </Tooltip>
    </span>
  )
}
