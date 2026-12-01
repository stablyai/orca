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
import { resolveVisibleWorkspaceHostIds } from '../../../../../shared/workspace-view/workspace-host-visibility'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { showDefaultBranchWorkspaces } from './default-branch-visibility-actions'

type HidesSomeInputs = readonly unknown[]
let hidesSomeCache: { inputs: HidesSomeInputs; result: boolean } | null = null

/** True when some shown project copy (per host) lists its default branch beside another workspace. */
function selectHidesSomeDefaultBranch(state: AppState): boolean {
  const worktreesByRepo = selectWorktreesByRepo(state)
  const inputs: HidesSomeInputs = [
    state.repos,
    worktreesByRepo,
    state.visibleWorkspaceHostIds,
    state.workspaceHostScope
  ]
  if (hidesSomeCache && inputs.every((input, i) => input === hidesSomeCache?.inputs[i])) {
    return hidesSomeCache.result
  }
  const shownHosts = resolveVisibleWorkspaceHostIds(
    state.visibleWorkspaceHostIds,
    state.workspaceHostScope
  )
  const result = state.repos.some((repo) => {
    if (isFolderRepo(repo) || isRepoHidden(repo)) {
      return false
    }
    const copies = new Map<string, { defaults: number; others: number }>()
    for (const worktree of worktreesByRepo[repo.id] ?? []) {
      // A row without a host stamp is local-era data; local is its host.
      const hostId = worktree.hostId ?? LOCAL_EXECUTION_HOST_ID
      if (worktree.isArchived || (shownHosts && !shownHosts.includes(hostId))) {
        continue
      }
      const copy = copies.get(hostId) ?? { defaults: 0, others: 0 }
      if (isDefaultBranchWorkspace(worktree, repo)) {
        copy.defaults += 1
      } else {
        copy.others += 1
      }
      copies.set(hostId, copy)
    }
    return [...copies.values()].some((copy) => copy.defaults > 0 && copy.others > 0)
  })
  hidesSomeCache = { inputs, result }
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
