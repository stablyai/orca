import { ChevronDown, Folder, GitBranch } from 'lucide-react'
import { branchDisplayName } from '../../workspace-card/identity/worktree-branch-display'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { CardHostBadge } from '../../workspace-card/host/CardHostBadge'
import { ThreadRowFrame } from './ThreadRowFrame'
import { WorkspaceRowHoverCard } from './WorkspaceRowHoverCard'
import type { ThreadListRow } from './unified-thread-rows'
import { useThreadHostName } from './use-thread-host-name'

export function ThreadListMoreLine({
  row,
  detailed,
  onToggle
}: {
  row: Extract<ThreadListRow, { kind: 'more' }>
  detailed: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = row.open ? t('threads.fewer', 'Show fewer') : t('threads.showMore', 'Show more')
  return (
    <button
      type="button"
      data-thread-target=""
      data-worktree-card-v2=""
      aria-expanded={row.open}
      onClick={onToggle}
      className={cn(
        'flex h-7 min-w-0 items-center gap-1 rounded-lg border border-transparent pr-2.25 text-left leading-none text-muted-foreground worktree-sidebar-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring',
        // Its fill and its words start where the rows' above it do.
        detailed ? 'ml-2.5 w-[calc(100%-0.625rem)] pl-2.25 text-xs' : 'w-full pl-7.75 text-2xs'
      )}
    >
      <span className="truncate">{label}</span>
      <ChevronDown
        aria-hidden
        className={cn(
          'size-2.5 shrink-0 transition-transform motion-reduce:transition-none',
          !row.open && '-rotate-90'
        )}
      />
    </button>
  )
}

/** A workspace that has no thread; its name starts under the project's name. */
export function ThreadListWorkspaceRow({
  worktree,
  repo,
  namesHomeHosts,
  selected,
  revealed,
  ungrouped
}: {
  worktree: Worktree
  repo: Repo | undefined
  namesHomeHosts: boolean
  selected: boolean
  revealed: boolean
  ungrouped: boolean
}): React.JSX.Element {
  const project = repo?.displayName
  const host = useThreadHostName(worktree, repo, namesHomeHosts)
  const name = worktree.displayName.trim() || branchDisplayName(worktree.branch)
  const place = [project, name, host].filter(Boolean).join(' · ')
  const Icon = worktree.branch ? GitBranch : Folder
  return (
    <WorkspaceRowHoverCard worktree={worktree} repo={repo}>
      <div className="pb-0.5">
        <ThreadRowFrame
          layout="compact"
          label={place}
          selected={selected}
          revealed={revealed}
          onOpen={() =>
            activateAndRevealWorkspace(worktree.id, {
              executionHostId: worktree.hostId,
              revealInSidebar: false
            })
          }
          lead={<Icon className="size-3.5" />}
        >
          <div className="flex h-6.5 items-center gap-1.5">
            <span
              aria-hidden
              className="min-w-0 flex-1 truncate text-[13px] leading-tight text-foreground"
            >
              {/* Without its heading, every project's own checkout would read "main". */}
              {ungrouped && worktree.isMainWorktree && project ? project : name}
            </span>
            {host ? <CardHostBadge card={{ worktree, repo: undefined }} label={host} /> : null}
          </div>
        </ThreadRowFrame>
      </div>
    </WorkspaceRowHoverCard>
  )
}
