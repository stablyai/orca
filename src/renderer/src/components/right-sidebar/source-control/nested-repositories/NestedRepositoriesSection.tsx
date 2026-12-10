import { useCallback, useMemo, useState } from 'react'
import { ChevronDown, LoaderCircle, Plus, RefreshCw, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { useAppStore } from '@/store'
import { cn } from '@/lib/class-names'
import { joinPath } from '@/lib/path'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { NestedRepositoryIndexAction } from '../../../../../../shared/git/status/nested-repository-status-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { NestedRepoScanLimitNotice } from '../../../repo/NestedRepoScanLimitNotice'
import { ActionButton } from '../listing/action-button'
import { SectionHeader } from '../listing/section-header'
import { NestedRepositoryCommitControl } from './NestedRepositoryCommitControl'
import { NestedRepositoryEntryRow } from './NestedRepositoryEntryRow'
import {
  shortBranchName,
  type NestedRepository,
  type NestedRepositoryGroup
} from './nested-repository-scan'
import { useNestedRepositories } from './use-nested-repositories'

/** A nested repository's rows stay readable without letting one huge repo monopolize the panel. */
const ENTRIES_PER_REPOSITORY_LIMIT = 40

export function NestedRepositoriesSection({
  worktreeId,
  worktreePath,
  connectionId,
  target,
  visible,
  filterQuery
}: {
  worktreeId: string
  worktreePath: string
  connectionId: string | null
  target: RuntimeClientTarget | null
  visible: boolean
  filterQuery: string
}) {
  const t = useTranslate()
  useUiLanguageRevision()
  // Discovery walks the worktree and status reads run in this app's main process only.
  const enabled = visible && connectionId === null && target?.kind === 'local'
  const {
    status,
    scan,
    repositories,
    statuses,
    error,
    statusError,
    isReadingStatus,
    isRefreshing,
    refresh,
    indexPaths,
    commit
  } = useNestedRepositories({ rootPath: worktreePath, enabled })
  const [collapsedSections, setCollapsedSections] = useState(false)
  const [collapsedRepositories, setCollapsedRepositories] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const [expandedRepositories, setExpandedRepositories] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const normalizedFilter = filterQuery.trim().toLowerCase()

  const groups = useMemo<NestedRepositoryGroup[]>(() => {
    const result: NestedRepositoryGroup[] = []
    for (const repository of repositories) {
      const entry = statuses[repository.path]
      const allEntries = entry?.status?.entries ?? []
      const entries = normalizedFilter
        ? allEntries.filter((candidate) =>
            `${repository.relativePath}/${candidate.path}`.toLowerCase().includes(normalizedFilter)
          )
        : allEntries
      const repositoryError = entry?.error ?? entry?.status?.readError ?? null
      if (entries.length === 0 && !(repositoryError !== null && !normalizedFilter)) {
        continue
      }
      const stagedCount = allEntries.filter((candidate) => candidate.area === 'staged').length
      result.push({
        repository,
        entries,
        stagedCount,
        pendingCount: allEntries.length - stagedCount,
        branch: shortBranchName(entry?.status?.branch),
        error: repositoryError,
        didHitLimit: entry?.status?.didHitLimit === true
      })
    }
    return result
  }, [normalizedFilter, repositories, statuses])

  const toggleRepository = useCallback((repositoryPath: string) => {
    setCollapsedRepositories((previous) => {
      const next = new Set(previous)
      if (next.has(repositoryPath)) {
        next.delete(repositoryPath)
      } else {
        next.add(repositoryPath)
      }
      return next
    })
  }, [])

  const toggleAllEntries = useCallback((repositoryPath: string) => {
    setExpandedRepositories((previous) => {
      const next = new Set(previous)
      if (next.has(repositoryPath)) {
        next.delete(repositoryPath)
      } else {
        next.add(repositoryPath)
      }
      return next
    })
  }, [])

  const handleIndex = useCallback(
    (repositoryPath: string, filePaths: readonly string[], action: NestedRepositoryIndexAction) => {
      void indexPaths(repositoryPath, filePaths, action).catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : String(error))
      })
    },
    [indexPaths]
  )

  const openEntry = useCallback(
    (repository: NestedRepository, entry: GitStatusEntry) => {
      const state = useAppStore.getState()
      state.openDiff(
        worktreeId,
        joinPath(repository.path, entry.path),
        `${repository.relativePath}/${entry.path}`,
        detectLanguage(entry.path),
        entry.area === 'staged',
        {
          ...(entry.area === 'staged' && entry.status === 'renamed' && entry.oldPath
            ? { oldPath: entry.oldPath }
            : {}),
          nestedRepositoryDiff: {
            rootPath: repository.path,
            authorizationRootPath: worktreePath,
            relativePath: entry.path
          }
        }
      )
    },
    [worktreeId, worktreePath]
  )

  if (!enabled) {
    return null
  }
  // A walk that timed out or was stopped with nothing found looks identical to "no nested repos",
  // so it must stay retryable instead of rendering nothing.
  const scanIncomplete = scan !== null && (scan.timedOut || scan.stopped)
  if (repositories.length === 0 && (status === 'error' || scanIncomplete)) {
    return (
      <div className="flex items-center gap-2 px-3 py-2 text-2xs text-muted-foreground">
        <TriangleAlert className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate" title={error ?? undefined}>
          {t(
            'auto.components.right.sidebar.SourceControl.nestedRepositoriesScanFailed',
            'Could not look for nested repositories.'
          )}
        </span>
        <Button variant="ghost" size="xs" onClick={refresh}>
          {t('auto.components.right.sidebar.SourceControl.nestedRepositoriesRetry', 'Retry')}
        </Button>
      </div>
    )
  }
  // Nothing to show until the walk proves there are nested repositories.
  if (repositories.length === 0 || (groups.length === 0 && normalizedFilter !== '')) {
    return null
  }

  const changedCount = groups.length
  const cleanCount = Math.max(0, repositories.length - changedCount)
  const unreadCount = repositories.filter(
    (repository) => statuses[repository.path] === undefined
  ).length
  const countTitle = t(
    'auto.components.right.sidebar.SourceControl.nestedRepositoriesCount',
    '{{changed}} of {{total}} nested repositories have changes',
    { changed: changedCount, total: repositories.length }
  )

  return (
    <section data-testid="source-control-nested-repositories" className="pb-2">
      <SectionHeader
        label={t(
          'auto.components.right.sidebar.SourceControl.nestedRepositories',
          'Nested repositories'
        )}
        count={changedCount}
        countTitle={countTitle}
        isCollapsed={collapsedSections}
        onToggle={() => setCollapsedSections((collapsed) => !collapsed)}
        actions={
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-5"
                disabled={isRefreshing}
                onClick={refresh}
                aria-label={t(
                  'auto.components.right.sidebar.SourceControl.nestedRepositoriesRefresh',
                  'Rescan nested repositories and refresh their changes'
                )}
              >
                {isRefreshing ? (
                  <LoaderCircle className="size-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="size-3.5" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {t(
                'auto.components.right.sidebar.SourceControl.nestedRepositoriesRefresh',
                'Rescan nested repositories and refresh their changes'
              )}
            </TooltipContent>
          </Tooltip>
        }
      />
      {!collapsedSections && (
        <div className="flex flex-col">
          {groups.map((group) => {
            const repositoryPath = group.repository.path
            const isCollapsed = collapsedRepositories.has(repositoryPath)
            const isExpanded = expandedRepositories.has(repositoryPath)
            const visibleEntries =
              isExpanded || group.entries.length <= ENTRIES_PER_REPOSITORY_LIMIT
                ? group.entries
                : group.entries.slice(0, ENTRIES_PER_REPOSITORY_LIMIT)
            return (
              <section key={repositoryPath} data-testid="nested-repository-group">
                <div className="group flex items-center gap-1 rounded-md pr-2 hover:bg-accent">
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pl-2 text-left"
                    onClick={() => toggleRepository(repositoryPath)}
                    aria-expanded={!isCollapsed}
                    title={repositoryPath}
                  >
                    <ChevronDown
                      className={cn(
                        'size-3.5 shrink-0 text-muted-foreground transition-transform',
                        isCollapsed && '-rotate-90'
                      )}
                    />
                    <span className="truncate text-xs font-medium text-foreground">
                      {group.repository.relativePath}
                    </span>
                    {group.error ? (
                      <span className="shrink-0 text-2xs text-muted-foreground">
                        {t(
                          'auto.components.right.sidebar.SourceControl.nestedRepositoryUnavailable',
                          'Unavailable'
                        )}
                      </span>
                    ) : group.branch ? (
                      <span className="truncate text-2xs text-muted-foreground">
                        {group.branch}
                      </span>
                    ) : null}
                    {!group.error && (
                      <span className="ml-auto shrink-0 text-2xs tabular-nums text-muted-foreground">
                        {group.didHitLimit ? `${group.entries.length}+` : group.entries.length}
                      </span>
                    )}
                  </button>
                  {!group.error && (
                    <div className="flex shrink-0 items-center gap-1">
                      {group.pendingCount > 0 && (
                        <span className="opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                          <ActionButton
                            icon={Plus}
                            title={t(
                              'auto.components.right.sidebar.SourceControl.nestedRepositoryStageAll',
                              'Stage all changes'
                            )}
                            onClick={() =>
                              handleIndex(
                                repositoryPath,
                                (statuses[repositoryPath]?.status?.entries ?? [])
                                  .filter((entry) => entry.area !== 'staged')
                                  .map((entry) => entry.path),
                                'stage'
                              )
                            }
                          />
                        </span>
                      )}
                      {group.stagedCount > 0 && (
                        <NestedRepositoryCommitControl
                          repositoryPath={repositoryPath}
                          stagedCount={group.stagedCount}
                          onCommit={commit}
                        />
                      )}
                    </div>
                  )}
                </div>
                {!isCollapsed && !group.error && (
                  <ul>
                    {visibleEntries.map((entry) => (
                      <NestedRepositoryEntryRow
                        key={`${entry.area}:${entry.path}`}
                        repository={group.repository}
                        entry={entry}
                        onOpen={openEntry}
                        onIndex={handleIndex}
                      />
                    ))}
                  </ul>
                )}
                {!isCollapsed &&
                  !group.error &&
                  group.entries.length > ENTRIES_PER_REPOSITORY_LIMIT && (
                    <button
                      type="button"
                      className="w-full py-1 pl-7 pr-2 text-left text-2xs text-muted-foreground hover:text-foreground"
                      onClick={() => toggleAllEntries(repositoryPath)}
                    >
                      {isExpanded
                        ? t(
                            'auto.components.right.sidebar.SourceControl.nestedRepositoryShowLess',
                            'Show fewer'
                          )
                        : t(
                            'auto.components.right.sidebar.SourceControl.nestedRepositoryShowAll',
                            'Show all {{count}} changes',
                            { count: group.entries.length }
                          )}
                    </button>
                  )}
              </section>
            )
          })}
          {(status === 'scanning' || isReadingStatus) && groups.length === 0 && (
            <div className="flex items-center gap-1.5 px-3 py-1 text-2xs text-muted-foreground">
              <LoaderCircle className="size-3 animate-spin" />
              {status === 'scanning'
                ? t(
                    'auto.components.right.sidebar.SourceControl.nestedRepositoriesScanning',
                    'Looking for nested repositories…'
                  )
                : t(
                    'auto.components.right.sidebar.SourceControl.nestedRepositoriesReading',
                    'Reading nested repository changes…'
                  )}
            </div>
          )}
          {cleanCount > 0 && !isReadingStatus && unreadCount === 0 && normalizedFilter === '' && (
            <div className="px-3 py-1 text-2xs text-muted-foreground">
              {t(
                'auto.components.right.sidebar.SourceControl.nestedRepositoriesClean',
                '{{count}} nested repositories have no changes',
                {
                  count: cleanCount,
                  defaultValue_one: '{{count}} nested repository has no changes'
                }
              )}
            </div>
          )}
          {error && (
            <div className="px-3 py-1 text-2xs text-muted-foreground" title={error}>
              {t(
                'auto.components.right.sidebar.SourceControl.nestedRepositoriesScanFailed',
                'Could not look for nested repositories.'
              )}
            </div>
          )}
          {statusError && (
            <div className="px-3 py-1 text-2xs text-muted-foreground" title={statusError}>
              {t(
                'auto.components.right.sidebar.SourceControl.nestedRepositoriesStatusFailed',
                'Could not read some nested repository changes.'
              )}
            </div>
          )}
          {scan && (scan.truncated || scan.timedOut || scan.stopped) && (
            <div className="px-3 pt-1">
              <NestedRepoScanLimitNotice scan={scan} />
            </div>
          )}
        </div>
      )}
    </section>
  )
}
