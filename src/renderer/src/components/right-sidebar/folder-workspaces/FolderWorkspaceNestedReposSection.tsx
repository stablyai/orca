import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, GitBranch } from 'lucide-react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../../../shared/project/source-control/multi-repo-source-control-types'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '@/components/ui/badge'

type FolderWorkspaceNestedReposSectionProps = {
  folderWorkspace: FolderWorkspace
  refreshTick: number
}

export function FolderWorkspaceNestedReposSection({
  folderWorkspace,
  refreshTick
}: FolderWorkspaceNestedReposSectionProps): React.JSX.Element | null {
  const [snapshot, setSnapshot] = useState<MultiRepoWorkspaceStatusSnapshot | null>(null)

  const isLocalFolder =
    !folderWorkspace.connectionId &&
    (!folderWorkspace.executionHostId ||
      folderWorkspace.executionHostId === LOCAL_EXECUTION_HOST_ID)

  const loadStatus = useCallback(async (): Promise<void> => {
    if (!isLocalFolder) {
      setSnapshot(null)
      return
    }
    try {
      const next = await window.api.projects.getMultiRepoStatus({
        workspaceRoot: folderWorkspace.folderPath,
        explicitMembers: folderWorkspace.taskFolderMembers,
        discoverNested: true
      })
      setSnapshot(next)
    } catch {
      setSnapshot(null)
    }
  }, [isLocalFolder, folderWorkspace.folderPath, folderWorkspace.taskFolderMembers])

  useEffect(() => {
    void loadStatus()
  }, [loadStatus, refreshTick])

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
  return (
    <div className="space-y-2">
      <div className="px-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
        {t('sourceControl.multiRepo.heading', 'Workspace repositories ({{count}})', {
          count: snapshot.repositories.length
        })}
      </div>
      {snapshot.repositories.map((repo) => {
        const isCollapsed = collapsedByRoot[repo.rootPath] ?? repo.changes.length === 0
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
                ) : (
                  <ul className="space-y-1">
                    {repo.changes.map((change) => (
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
