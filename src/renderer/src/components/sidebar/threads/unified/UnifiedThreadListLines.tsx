import { ChevronDown, Folder, GitBranch } from 'lucide-react'
import { branchDisplayName } from '../../workspace-card/identity/worktree-branch-display'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { CardHostBadge } from '../../workspace-card/host/CardHostBadge'
import { ThreadRowFrame } from './ThreadRowFrame'
import type { ThreadListRow } from './unified-thread-rows'
import { useHomeHostName } from './use-home-host-name'

export function ThreadListMoreLine({
  row,
  onToggle
}: {
  row: Extract<ThreadListRow, { kind: 'more' }>
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label =
    row.of === 'threads'
      ? row.open
        ? t('threads.fewer', 'Show fewer')
        : t('threads.more', '{{count}} more', { count: row.count })
      : t('threads.emptyWorkspaces', '{{count}} workspaces with no threads', {
          count: row.count,
          defaultValue_one: '{{count}} workspace with no threads'
        })
  return (
    <button
      type="button"
      data-thread-target=""
      data-worktree-card-v2=""
      aria-expanded={row.open}
      onClick={onToggle}
      // A thread row without its state and agent, so the words start under the project's name.
      className="ml-1 flex h-7 w-[calc(100%-0.25rem)] min-w-0 items-center gap-1 rounded-lg border border-transparent pr-3.5 pl-[27px] text-left text-[11px] leading-none text-muted-foreground worktree-sidebar-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring"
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
  project,
  namesHomeHosts,
  selected,
  revealed,
  ungrouped
}: {
  worktree: Worktree
  project: string | undefined
  namesHomeHosts: boolean
  selected: boolean
  revealed: boolean
  ungrouped: boolean
}): React.JSX.Element {
  const host = useHomeHostName(worktree, namesHomeHosts)
  const name = worktree.displayName.trim() || branchDisplayName(worktree.branch)
  const place = [project, name, host].filter(Boolean).join(' · ')
  const Icon = worktree.branch ? GitBranch : Folder
  return (
    <div className="pb-0.5">
      <ThreadRowFrame
        label={place}
        title={place}
        selected={selected}
        revealed={revealed}
        onOpen={() =>
          activateAndRevealWorkspace(worktree.id, {
            executionHostId: worktree.hostId,
            revealInSidebar: false
          })
        }
        state={<Icon className="size-3" />}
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
  )
}
