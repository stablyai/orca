import React, { useMemo } from 'react'
import { CircleX, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  findProjectWindowRepo,
  openProjectWindowCreateComposer
} from '@/lib/workspace/creation/project-window-create-target'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { everyUserProjectHidden } from '../../../../../../shared/project/catalog/hidden-projects'
import type { ProjectWindowScope } from '../../../../../../shared/sidebar-list/project-window-scope'
import { WorktreeListShortcutKeyboard } from '../navigation/WorktreeListShortcutKeyboard'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { useSleepingWorkspacesFooter } from './SleepingWorkspacesFooter'

const NO_VISIBLE_WORKTREES: readonly Worktree[] = []

export function SidebarWorktreeListEmptyState({
  hasFilters,
  onClearFilters,
  projectWindowScope
}: {
  hasFilters: boolean
  onClearFilters: () => void
  projectWindowScope?: ProjectWindowScope
}): React.JSX.Element {
  const t = useTranslate()
  const discoveryCompleted = useAppStoreKey('startupWorktreeRefreshCompleted')
  const repos = useAppStoreKey('repos')
  const projectScope = projectWindowScope?.kind === 'project' ? projectWindowScope : null
  const scopedRepo = useMemo(
    () => (projectScope ? findProjectWindowRepo(repos, projectScope) : undefined),
    [projectScope, repos]
  )
  const everyProjectHidden = useMemo(
    () => !projectScope && everyUserProjectHidden(repos),
    [projectScope, repos]
  )
  // Why empty: this state renders only when no workspace row is visible.
  const footer = useSleepingWorkspacesFooter(NO_VISIBLE_WORKTREES, projectWindowScope)
  if (projectWindowScope?.kind === 'pending' || projectWindowScope?.kind === 'tab') {
    return (
      <div
        data-worktree-sidebar-container
        data-contextual-tour-target="workspace-list"
        className="relative min-h-0 flex-1"
      />
    )
  }
  return (
    <div
      data-worktree-sidebar-container
      data-contextual-tour-target="workspace-list"
      className="relative min-h-0 flex-1"
    >
      {/* The viewport that owns the workspace shortcuts isn't mounted without rows; Bots rows still cycle. */}
      <WorktreeListShortcutKeyboard />
      <div className="worktree-sidebar-scrollbar flex h-full flex-col overflow-y-auto overflow-x-hidden pl-1 pt-px">
        <div className="flex flex-col items-center gap-2 px-4 py-6 text-center text-[11px] text-muted-foreground">
          {discoveryCompleted && (
            <span>
              {projectScope && !hasFilters && scopedRepo
                ? t('sidebar.projectWindow.emptyWorkspaces', 'No workspaces in {{project}}', {
                    project: scopedRepo.displayName
                  })
                : t('auto.components.sidebar.WorktreeList.b7acbf038b', 'No workspaces found')}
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
          {hasFilters ? (
            <Button
              variant="secondary"
              size="xs"
              onClick={onClearFilters}
              className="gap-1.5 border border-border/80 text-[11px]"
            >
              <CircleX className="size-3.5" />
              {t('auto.components.sidebar.WorktreeList.370c6a55dd', 'Clear Filters')}
            </Button>
          ) : projectScope ? (
            <Button
              variant="secondary"
              size="xs"
              onClick={() => {
                openProjectWindowCreateComposer('sidebar')
              }}
              className="gap-1.5 border border-border/80 text-[11px]"
            >
              <Plus className="size-3.5" />
              {t('auto.components.sidebar.SidebarHeader.92154beb7e', 'New workspace')}
            </Button>
          ) : null}
        </div>
        {footer}
      </div>
    </div>
  )
}
