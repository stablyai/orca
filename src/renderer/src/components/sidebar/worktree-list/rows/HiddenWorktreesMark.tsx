import React, { useState } from 'react'
import { EyeOff } from 'lucide-react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { getRepoHostIdentity } from '#shared/repository/repo-host-identity'
import type { Repo } from '#shared/repository/repo-types'
import type { GroupHeaderRow, HiddenWorktreesNoticeRow } from '#shared/sidebar-list/row-types'
import type { ImportedWorktreeCardActionState } from '../listing/imported-worktrees-card-actions'
import type { NewExternalWorktreesInboxActionState } from '../listing/new-external-worktrees-inbox-actions'
import { COMPACT_TREE_REVEAL } from './compact-tree-reveal'
import { stopNestedWorktreeCardBubble } from './header-event-guards'

const LazyImportedWorktreesVisibilityLine = lazyWithRetry(
  () => import('../listing/ImportedWorktreesVisibilityLine'),
  { reloadKey: 'imported-worktrees-visibility-line' }
)

const LazyNewExternalWorktreesInboxLine = lazyWithRetry(
  () => import('../listing/NewExternalWorktreesInboxLine'),
  { reloadKey: 'new-external-worktrees-inbox-line' }
)

export type HiddenWorktreesActions = {
  importedState: ReadonlyMap<string, ImportedWorktreeCardActionState>
  inboxState: ReadonlyMap<string, NewExternalWorktreesInboxActionState>
  onShow: (repo: Repo) => void
  onKeepHidden: (repo: Repo) => void
  onReview: (repo: Repo) => void
  onSuppress: (repo: Repo) => void
}

function hiddenCountOf(notice: HiddenWorktreesNoticeRow): number {
  return notice.type === 'new-external-worktrees-inbox'
    ? notice.inboxWorktrees.length
    : notice.hiddenWorktrees.length
}

/** Compact tree: a project's hidden-worktree lines as one small count, with the lines behind a click. */
export function HiddenWorktreesMark({
  row,
  label,
  actions
}: {
  row: GroupHeaderRow
  label: string
  actions: HiddenWorktreesActions
}): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const notices = row.hiddenWorktreeNotices ?? []
  const count = notices.reduce((total, notice) => total + hiddenCountOf(notice), 0)
  if (count === 0) {
    return null
  }
  const noun = t(
    'auto.components.sidebar.NewExternalWorktreesInboxLine.hiddenWorktreesNoun',
    'hidden worktrees',
    { count, defaultValue_one: 'hidden worktree' }
  )
  const closeThen = (action: (repo: Repo) => void, repo: Repo) => () => {
    setOpen(false)
    action(repo)
  }
  return (
    // Why the stops: the popover's events bubble here through its portal and would fold or open the row.
    <span
      className={cn('inline-flex shrink-0', COMPACT_TREE_REVEAL)}
      onClick={stopNestedWorktreeCardBubble}
      onDoubleClick={stopNestedWorktreeCardBubble}
      onPointerDown={stopNestedWorktreeCardBubble}
      onKeyDown={stopNestedWorktreeCardBubble}
      onContextMenu={stopNestedWorktreeCardBubble}
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            title={`${count} ${noun}`}
            aria-label={t(
              'auto.components.sidebar.NewExternalWorktreesInboxLine.reviewHiddenWorktrees',
              'Review {{count}} hidden worktrees in {{scope}}',
              {
                count,
                scope: label,
                defaultValue_one: 'Review {{count}} hidden worktree in {{scope}}'
              }
            )}
            className="inline-flex h-5 shrink-0 cursor-pointer items-center gap-0.5 rounded-[4px] px-1 text-3xs text-muted-foreground tabular-nums opacity-70 outline-none transition-[color,background-color,opacity] hover:bg-worktree-sidebar-accent hover:text-worktree-sidebar-accent-foreground hover:opacity-100 focus-visible:ring-2 focus-visible:ring-worktree-sidebar-ring aria-expanded:bg-worktree-sidebar-accent aria-expanded:opacity-100"
          >
            <EyeOff className="size-3" aria-hidden="true" />
            {count}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" scrollable className="w-72">
          <div className="p-1">
            <React.Suspense fallback={null}>
              {notices.map((notice) => {
                const key = getRepoHostIdentity(notice.repo)
                if (notice.type === 'new-external-worktrees-inbox') {
                  const state = actions.inboxState.get(key)
                  return (
                    <LazyNewExternalWorktreesInboxLine
                      key={notice.key}
                      className="m-0"
                      repoDisplayName={notice.repo.displayName}
                      hostContextLabel={notice.hostContextLabel}
                      hostContextHostId={notice.hostContextHostId}
                      inboxCount={notice.inboxWorktrees.length}
                      pending={state?.pending ?? false}
                      error={state?.error ?? null}
                      onReview={closeThen(actions.onReview, notice.repo)}
                      onSuppress={closeThen(actions.onSuppress, notice.repo)}
                    />
                  )
                }
                const state = actions.importedState.get(key)
                return (
                  <LazyImportedWorktreesVisibilityLine
                    key={notice.key}
                    className="m-0"
                    defaultExpanded
                    repoDisplayName={notice.repo.displayName}
                    hostContextLabel={notice.hostContextLabel}
                    hostContextHostId={notice.hostContextHostId}
                    hiddenWorktrees={notice.hiddenWorktrees}
                    pending={state?.pending ?? false}
                    error={state?.error ?? null}
                    onShow={() => actions.onShow(notice.repo)}
                    onKeepHidden={
                      state?.forceVisible !== true
                        ? () => actions.onKeepHidden(notice.repo)
                        : undefined
                    }
                  />
                )
              })}
            </React.Suspense>
          </div>
        </PopoverContent>
      </Popover>
    </span>
  )
}
