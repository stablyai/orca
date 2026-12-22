import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, GitBranch } from 'lucide-react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../../../shared/project/source-control/multi-repo-source-control-types'
import {
  createSourceControlFileFilterState,
  filterSourceControlPathEntries
} from '../../../../../shared/source-control/listing/source-control-file-filter'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '@/components/ui/badge'
import { usePersistedSourceControlFileFilter } from '../source-control/panel/source-control-file-filter-persistence'

type FolderWorkspaceNestedReposSectionProps = {
  folderWorkspace: FolderWorkspace
  refreshTick: number
}

export function FolderWorkspaceNestedReposSection({
  folderWorkspace,
  refreshTick
}: FolderWorkspaceNestedReposSectionProps): React.JSX.Element | null {
  const [read, setRead] = useState<{
    folderPath: string
    snapshot: MultiRepoWorkspaceStatusSnapshot | null
  } | null>(null)

  const isLocalFolder =
    !folderWorkspace.connectionId &&
    (!folderWorkspace.executionHostId ||
      folderWorkspace.executionHostId === LOCAL_EXECUTION_HOST_ID)
  const { folderPath, taskFolderMembers } = folderWorkspace
  const snapshot = isLocalFolder && read?.folderPath === folderPath ? read.snapshot : null

  useEffect(() => {
    if (!isLocalFolder) {
      return
    }
    let active = true
    const settle = (next: MultiRepoWorkspaceStatusSnapshot | null): void => {
      if (active) {
        setRead({ folderPath, snapshot: next })
      }
    }
    void window.api.projects
      .getMultiRepoStatus({
        workspaceRoot: folderPath,
        explicitMembers: taskFolderMembers,
        discoverNested: true
      })
      .then(settle, () => settle(null))
    return () => {
      active = false
    }
  }, [isLocalFolder, folderPath, taskFolderMembers, refreshTick])

  if (!snapshot || snapshot.repositories.length === 0) {
    return null
  }

  return <RepositoryStatusList snapshot={snapshot} />
}

export function RepositoryStatusList({
  snapshot
}: {
  snapshot: MultiRepoWorkspaceStatusSnapshot
}): React.JSX.Element {
  const t = useTranslate()
  const [collapsedByRoot, setCollapsedByRoot] = useState<Record<string, boolean>>({})
  const { excludePattern, excludeEnabled } = usePersistedSourceControlFileFilter()
  const excludeFilter = useMemo(
    () =>
      createSourceControlFileFilterState({
        query: '',
        excludePattern,
        excludeEnabled
      }),
    [excludeEnabled, excludePattern]
  )
  return (
    <div className="space-y-2">
      <div className="px-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
        {t('sourceControl.multiRepo.heading', 'Workspace repositories ({{count}})', {
          count: snapshot.repositories.length
        })}
      </div>
      {snapshot.repositories.map((repo) => {
        const visibleChanges = filterSourceControlPathEntries(repo.changes, excludeFilter)
        const hiddenCount = Math.max(0, repo.changes.length - visibleChanges.length)
        const isCollapsed = collapsedByRoot[repo.rootPath] ?? visibleChanges.length === 0
        return (
          <section
            key={repo.rootPath}
            className="overflow-hidden rounded-lg border border-border bg-card"
          >
            <button
              aria-expanded={!isCollapsed}
              type="button"
              onClick={() =>
                setCollapsedByRoot((prev) => ({ ...prev, [repo.rootPath]: !isCollapsed }))
              }
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-accent"
            >
              {isCollapsed ? (
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate font-medium text-foreground">{repo.displayName}</span>
              {repo.branch ? (
                <span className="inline-flex items-center gap-1 truncate font-mono text-2xs text-muted-foreground">
                  <GitBranch className="size-3 shrink-0" />
                  {repo.branch}
                </span>
              ) : null}
              <Badge variant="secondary" className="ml-auto shrink-0">
                {repo.error
                  ? t('sourceControl.multiRepo.unavailable', 'Unavailable')
                  : hiddenCount > 0
                    ? `${visibleChanges.length}/${repo.changes.length}`
                    : repo.changes.length}
              </Badge>
            </button>
            {!isCollapsed ? (
              <div className="border-t border-border px-3 py-2">
                {repo.error ? (
                  <p className="text-2xs text-destructive wrap-anywhere">{repo.error}</p>
                ) : repo.changes.length === 0 ? (
                  <p className="text-2xs text-muted-foreground">
                    {t('sourceControl.multiRepo.clean', 'Working tree clean')}
                  </p>
                ) : visibleChanges.length === 0 ? (
                  <p className="text-2xs text-muted-foreground">
                    {t(
                      'sourceControl.multiRepo.allHidden',
                      'All {{count}} changes hidden by exclude rules',
                      { count: repo.changes.length }
                    )}
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {visibleChanges.map((change) => (
                      <li
                        key={change.path}
                        className="flex items-center justify-between gap-2 font-mono text-2xs"
                      >
                        <span className="truncate text-foreground">{change.path}</span>
                        <span className="shrink-0 text-muted-foreground">
                          {change.untracked
                            ? 'U'
                            : change.staged && change.unstaged
                              ? `${change.indexStatus}${change.worktreeStatus}`
                              : change.staged
                                ? change.indexStatus
                                : change.worktreeStatus}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
          </section>
        )
      })}
    </div>
  )
}
