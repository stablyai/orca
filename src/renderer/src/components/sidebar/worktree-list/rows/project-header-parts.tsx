import React, { useMemo } from 'react'
import { ChevronRight, GitBranch, MessageSquare, MessageSquarePlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  handleRepoHeaderActionPointerDown,
  stopRepoHeaderKeyboardToggle
} from './header-event-guards'
import { startProjectChat } from './start-chat'
import { cn } from '@/lib/class-names'
import { useNow } from '@/lib/window-activity/use-now'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import StatusIndicator from '../../workspace-card/surface/StatusIndicator'
import { useHostScopedWorktreeActivityStatuses } from '../../workspace-card/activity/use-worktree-activity-statuses'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type { WorktreeStatus } from '#shared/worktree/row-display/worktree-status-rollup'
import type { GroupHeaderRow } from '#shared/sidebar-list/row-types'
import {
  headerHostId,
  isProjectHome,
  mainCheckoutOf,
  useChatCounts
} from '../listing/project-chat-rows'
import { useShownHere } from '../listing/use-shown-here'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'

// The sidebar dot's priority order; a collapsed project shows its most urgent workspace.
const STATUS_PRIORITY: readonly WorktreeStatus[] = [
  'permission',
  'failed',
  'working',
  'monitoring',
  'unconfirmed',
  'interrupted'
]

export function HeaderChevron({ collapsed }: { collapsed: boolean }): React.JSX.Element {
  return (
    <ChevronRight
      aria-hidden
      className={cn(
        'size-3 shrink-0 text-muted-foreground transition-transform',
        !collapsed && 'rotate-90'
      )}
    />
  )
}

/** A collapsed project's one-line summary: most urgent status, chat and worktree counts, last activity. */
export const ProjectSummary = React.memo(function ProjectSummary({
  repo,
  hostRepos,
  hostId,
  visibleWorktrees
}: {
  repo: Repo
  hostRepos: GroupHeaderRow['hostRepos']
  /** The header's host section; a project on several hosts summarizes each copy apart. */
  hostId: ExecutionHostId | undefined
  /** The list's rows after its filters, collapsed ones included. */
  visibleWorktrees: readonly Worktree[]
}): React.JSX.Element {
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  const { hostOf, isShownHere } = useShownHere()
  const worktrees = useMemo(() => {
    const repoIds = new Set([repo.id, ...[...(hostRepos?.values() ?? [])].map(({ id }) => id)])
    // As when open: Chats lists a main checkout even when its row is filtered out.
    const homes = [...repoIds].flatMap((id) =>
      (worktreesByRepo[id] ?? []).filter((home) => isProjectHome(home) && isShownHere(home))
    )
    const rows = visibleWorktrees.filter((row) => repoIds.has(row.repoId) && !isProjectHome(row))
    return [...homes, ...rows].filter((worktree) => !hostId || hostOf(worktree) === hostId)
  }, [worktreesByRepo, visibleWorktrees, repo, hostRepos, hostId, hostOf, isShownHere])
  const mains = useMemo(() => worktrees.filter(isProjectHome), [worktrees])
  const refs = useMemo(
    () => worktrees.map((row) => ({ id: row.id, hostId: getWorktreeExecutionHostId(row, repo) })),
    [worktrees, repo]
  )
  const statuses = new Set(useHostScopedWorktreeActivityStatuses(refs).values())
  const status = STATUS_PRIORITY.find((candidate) => statuses.has(candidate)) ?? null
  const chats = useChatCounts(mains).reduce((sum, count) => sum + count, 0)
  const now = useNow(60_000)
  const locale = useIntlLocale()
  const worktreeCount = worktrees.length - mains.length
  const lastActivityAt = Math.max(0, ...worktrees.map((worktree) => worktree.lastActivityAt))
  return (
    // Hidden under the hover actions, which would otherwise cover it only in part.
    <span className="ml-auto flex shrink-0 items-center gap-2 pl-2 text-[11px] font-normal text-muted-foreground group-hover:invisible">
      {status ? <StatusIndicator status={status} /> : null}
      {chats > 0 ? (
        <span className="flex items-center gap-0.5">
          <MessageSquare className="size-3" aria-hidden />
          {chats}
        </span>
      ) : null}
      {worktreeCount > 0 ? (
        <span className="flex items-center gap-0.5">
          <GitBranch className="size-3" aria-hidden />
          {worktreeCount}
        </span>
      ) : null}
      {lastActivityAt > 0 ? <span>{formatUiShortTimeAgo(lastActivityAt, locale, now)}</span> : null}
    </span>
  )
})

/** The header's "new chat" action, so a collapsed or long project can start one without scrolling to its "+ chat". */
export const ProjectChatHeaderButton = React.memo(function ProjectChatHeaderButton({
  repo,
  label,
  hostId
}: {
  repo: Repo
  label: string
  hostId: ExecutionHostId | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  const main = useAppStoreKey('worktreesByRepo', (worktreesByRepo) =>
    mainCheckoutOf(repo, worktreesByRepo, headerHostId(hostId, repo))
  )
  if (!main) {
    return null
  }
  const title = t('components.sidebar.projectChats.newChatIn', 'New chat in {{name}}', {
    name: label
  })
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          // Muted until hovered, at the 20px of the header's other actions.
          variant="muted-field-icon"
          size="icon-xs"
          className="size-5 shrink-0"
          data-repo-header-action=""
          aria-label={title}
          onKeyDown={stopRepoHeaderKeyboardToggle}
          onPointerDown={handleRepoHeaderActionPointerDown}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            startProjectChat({ id: main.id, hostId: getWorktreeExecutionHostId(main, repo) })
          }}
        >
          <MessageSquarePlus className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {title}
      </TooltipContent>
    </Tooltip>
  )
})
