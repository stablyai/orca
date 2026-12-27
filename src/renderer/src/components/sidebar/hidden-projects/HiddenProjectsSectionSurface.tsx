import React, { useId, useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '@/store'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import { useTranslate } from '@/i18n/use-translate'
import { Collapse } from '@/components/ui/collapse'
import { Button } from '@/components/ui/button'
import { RepoMark } from '@/components/repo/RepoMark'
import { cn } from '@/lib/class-names'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import { isRepoHidden } from '../../../../../shared/project/catalog/hidden-projects'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getRepoDisplayLabelsByPath } from '../../../../../shared/repository/appearance/repo-display-labels'
import { hiddenProjectLabel } from './hidden-project-label'
import { showHiddenProjectInSidebar } from './set-project-hidden'

function selectHiddenRepos(repos: readonly Repo[]): Repo[] {
  return repos
    .filter(isRepoHidden)
    .sort(
      (a, b) => (b.hiddenAt ?? 0) - (a.hiddenAt ?? 0) || a.displayName.localeCompare(b.displayName)
    )
}

const HiddenProjectsSectionSurface = React.memo(function HiddenProjectsSectionSurface() {
  const t = useTranslate()
  const listId = useId()
  const repos = useUserManagedRepos()
  const hiddenRepos = useMemo(() => selectHiddenRepos(repos), [repos])
  // Label over every project, so a hidden project keeps its parent folder once its twin is visible too.
  const repoLabels = useMemo(() => getRepoDisplayLabelsByPath(repos), [repos])
  const [expanded, setExpanded] = useState(false)
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(new Set())
  // Name hosts only when one is not this computer; a local-only list needs no host column.
  // Why: this selector reruns on every store write; skip it while the list is collapsed.
  const hostLabels = useAppStore(
    useShallow((state) =>
      expanded &&
      hiddenRepos.some((repo) => getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID)
        ? hiddenRepos.map((repo) =>
            selectExecutionHostDisplayLabel(state, getRepoExecutionHostId(repo))
          )
        : null
    )
  )
  if (hiddenRepos.length === 0) {
    return null
  }

  const show = async (repo: Repo, key: string): Promise<void> => {
    setPendingKeys((previous) => new Set(previous).add(key))
    await showHiddenProjectInSidebar(repo)
    setPendingKeys((previous) => {
      const next = new Set(previous)
      next.delete(key)
      return next
    })
  }

  return (
    <section
      data-testid="hidden-projects"
      className="max-h-[40%] shrink-0 overflow-y-auto border-t border-worktree-sidebar-border px-2 py-1 scrollbar-sleek"
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded((value) => !value)}
        className="flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 text-left text-[11px] leading-none text-muted-foreground transition-colors hover:bg-worktree-sidebar-accent hover:text-worktree-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring"
      >
        <span className="min-w-0 truncate">
          {t('sidebar.hiddenProjects.sectionTitle', 'Hidden projects ({{count}})', {
            count: hiddenRepos.length
          })}
        </span>
        <ChevronRight
          className={cn(
            'size-3 shrink-0 transition-transform motion-reduce:transition-none',
            expanded && 'rotate-90'
          )}
          aria-hidden="true"
        />
      </button>
      <Collapse open={expanded} keepMounted id={listId}>
        <ul
          className="flex flex-col pb-1"
          aria-label={t('sidebar.hiddenProjects.listLabel', 'Hidden projects')}
        >
          {hiddenRepos.map((repo, index) => {
            // The full row identity: paired-server twins share id and host, differing by SSH target.
            const key = getRepoRowIdentity(repo)
            const hostLabel = hostLabels?.[index]
            const label = hiddenProjectLabel(repo, repoLabels)
            return (
              <li
                key={key}
                data-testid="hidden-project"
                className="group/hidden-project flex h-7 min-w-0 items-center gap-1.5 rounded-md pl-1.5 pr-0.5 transition-colors hover:bg-worktree-sidebar-accent focus-within:bg-worktree-sidebar-accent"
              >
                <RepoMark repo={repo} size="md" />
                <span className="min-w-0 flex-1 truncate text-[13px] leading-4">{label}</span>
                {hostLabel ? (
                  <span className="min-w-0 max-w-[40%] shrink truncate text-[10px] leading-none text-muted-foreground">
                    {hostLabel}
                  </span>
                ) : null}
                {/* Revealed on row hover; focus-within keeps it visible for keyboard users. */}
                <span className="flex shrink-0 can-hover:opacity-0 can-hover:group-hover/hidden-project:opacity-100 focus-within:opacity-100">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={pendingKeys.has(key)}
                    aria-label={
                      hostLabel
                        ? t(
                            'sidebar.hiddenProjects.showOnHostAriaLabel',
                            'Show {{name}} on {{host}} in the sidebar',
                            { name: label, host: hostLabel }
                          )
                        : t(
                            'sidebar.hiddenProjects.showAriaLabel',
                            'Show {{name}} in the sidebar',
                            {
                              name: label
                            }
                          )
                    }
                    onClick={() => void show(repo, key)}
                    className="shrink-0"
                  >
                    {t('sidebar.hiddenProjects.show', 'Show')}
                  </Button>
                </span>
              </li>
            )
          })}
        </ul>
      </Collapse>
    </section>
  )
})

export default HiddenProjectsSectionSurface
