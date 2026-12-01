import { EyeOff, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { isRepoHidden } from '../../../../../shared/project/catalog/hidden-projects'
import { isDefaultBranchWorkspace } from '../../../../../shared/worktree/visibility/workspace-kinds'
import { showDefaultBranchWorkspaces } from './default-branch-visibility-actions'

let hidesSomeCache: { repos: unknown; byRepo: unknown; result: boolean } | null = null

/** True when some shown project has a default branch the hide removes (one with other workspaces). */
function selectHidesSomeDefaultBranch(state: AppState): boolean {
  const worktreesByRepo = selectWorktreesByRepo(state)
  if (hidesSomeCache?.repos === state.repos && hidesSomeCache.byRepo === worktreesByRepo) {
    return hidesSomeCache.result
  }
  const result = state.repos.some((repo) => {
    if (isFolderRepo(repo) || isRepoHidden(repo)) {
      return false
    }
    const live = (worktreesByRepo[repo.id] ?? []).filter((worktree) => !worktree.isArchived)
    const defaults = live.filter((worktree) => isDefaultBranchWorkspace(worktree, repo)).length
    return defaults > 0 && live.length > defaults
  })
  hidesSomeCache = { repos: state.repos, byRepo: worktreesByRepo, result }
  return result
}

/** Explains the default hide once, with an option to show the branch again. */
export function DefaultBranchHiddenNotice(): React.JSX.Element | null {
  const t = useTranslate()
  const show = useAppStore(
    (s) => s.persistedUIReady && s.hideDefaultBranchWorkspace && !s.defaultBranchHiddenNoticeSeen
  )
  const hidesSomething = useAppStore(selectHidesSomeDefaultBranch)
  if (!show || !hidesSomething) {
    return null
  }
  const dismiss = (): void => useAppStore.getState().markDefaultBranchHiddenNoticeSeen()
  return (
    <section className="my-0.5 shrink-0 pl-2.5 pr-3 text-worktree-sidebar-foreground">
      <div className="flex min-h-7 min-w-0 items-center gap-2 text-2xs leading-none text-muted-foreground">
        <EyeOff className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 leading-snug">
          {t('sidebar.defaultBranchHiddenNotice.defaultHidden', 'Default branch hidden')}
          <span className="px-1 opacity-50" aria-hidden="true">
            ·
          </span>
          <button
            type="button"
            onClick={showDefaultBranchWorkspaces}
            className="rounded-sm text-muted-foreground underline-offset-2 hover:text-worktree-sidebar-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {t('sidebar.defaultBranchHiddenNotice.show', 'show')}
          </button>
        </span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t(
                'sidebar.defaultBranchHiddenNotice.dismissAriaLabel',
                'Got it, keep the default branch hidden'
              )}
              onClick={dismiss}
              className="shrink-0"
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {t('sidebar.defaultBranchHiddenNotice.dismissTooltip', 'Got it')}
          </TooltipContent>
        </Tooltip>
      </div>
    </section>
  )
}
