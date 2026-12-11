import React, { useMemo } from 'react'
import { CircleX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { everyUserProjectHidden } from '../../../../../../shared/project/catalog/hidden-projects'
import { shouldShowClearFilters } from './sidebar-empty-state-gate'

export function SidebarWorktreeListEmptyState({
  hasFilters,
  onClearFilters
}: {
  hasFilters: boolean
  onClearFilters: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const discoveryCompleted = useAppStore((s) => s.startupWorktreeRefreshCompleted)
  const repos = useAppStore((s) => s.repos)
  const listedRepoCount = useAppStore((s) => Object.keys(s.worktreesByRepo).length)
  const everyProjectHidden = useMemo(() => everyUserProjectHidden(repos), [repos])
  return (
    <div
      data-worktree-sidebar-container
      data-contextual-tour-target="workspace-list"
      className="relative min-h-0 flex-1"
    >
      <div className="worktree-sidebar-scrollbar flex h-full flex-col overflow-y-auto overflow-x-hidden pl-1 pt-px">
        <div className="flex flex-col items-center gap-2 px-4 py-6 text-center text-[11px] text-muted-foreground">
          {discoveryCompleted && (
            <span>
              {t('auto.components.sidebar.WorktreeList.b7acbf038b', 'No workspaces found')}
            </span>
          )}
          {everyProjectHidden && (
            <span>
              {t(
                'sidebar.hiddenProjects.allHidden',
                'Every project is hidden. Show one from Hidden projects below.'
              )}
            </span>
          )}
          {shouldShowClearFilters({
            hasFilters,
            startupListingCompleted: discoveryCompleted,
            listedRepoCount
          }) && (
            <Button
              variant="secondary"
              size="xs"
              onClick={onClearFilters}
              className="gap-1.5 border border-border/80 text-[11px]"
            >
              <CircleX className="size-3.5" />
              {t('auto.components.sidebar.WorktreeList.370c6a55dd', 'Clear Filters')}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
