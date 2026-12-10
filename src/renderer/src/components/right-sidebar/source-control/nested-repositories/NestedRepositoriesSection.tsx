import { useCallback, useMemo, useState } from 'react'
import { LoaderCircle, RefreshCw, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { NestedRepositoryIndexAction } from '../../../../../../shared/git/status/nested-repository-status-types'
import type { GitStageWorktreeScope } from '../../../../../../shared/git/paths/git-stage-worktree-scope'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ConflictResolution } from '../../../../../../shared/source-control/listing/source-control-entry-actions'
import type { SourceControlViewMode } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import { NestedRepoScanLimitNotice } from '../../../repo/NestedRepoScanLimitNotice'
import { BulkActionBar } from '../commit/bulk-action-bar'
import { SourceControlDiscardDialog } from '../commit/discard-dialog'
import { SectionHeader } from '../listing/section-header'
import { NestedRepositoryGroupSection } from './NestedRepositoryGroupSection'
import { openNestedRepositoryEntry } from './nested-repository-entry-open'
import { buildNestedRepositoryGroups } from './nested-repository-groups'
import type { NestedRepository } from './nested-repository-scan'
import { EMPTY_COLLAPSED_TREE_DIRS, toggleCollapsedTreeDir } from './nested-repository-tree'
import { useNestedRepositories } from './use-nested-repositories'
import { useNestedRepositoryBulkActions } from './use-nested-repository-bulk-actions'
import { useNestedRepositoryDiscard } from './use-nested-repository-discard'
import {
  buildNestedSelectionRows,
  useNestedRepositorySelection
} from './use-nested-repository-selection'
import { useNestedRepositorySubmodules } from './use-nested-repository-submodules'

/** A nested repository's rows stay readable without letting one huge repo monopolize the panel. */
const ENTRIES_PER_REPOSITORY_LIMIT = 40

export function NestedRepositoriesSection({
  worktreeId,
  worktreePath,
  connectionId,
  target,
  visible,
  filterQuery,
  viewMode
}: {
  worktreeId: string
  worktreePath: string
  connectionId: string | null
  target: RuntimeClientTarget | null
  visible: boolean
  filterQuery: string
  viewMode: SourceControlViewMode
}) {
  const t = useTranslate()
  useUiLanguageRevision()
  // Discovery walks the worktree and status reads run in this app's main process only.
  const enabled = visible && connectionId === null && target?.kind === 'local'
  const [collapsedSections, setCollapsedSections] = useState(false)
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
    commit,
    resolveConflict,
    push,
    generateCommitMessage,
    cancelGenerateCommitMessage
  } = useNestedRepositories({
    rootPath: worktreePath,
    enabled,
    pollEnabled: enabled && !collapsedSections
  })
  const [collapsedRepositories, setCollapsedRepositories] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const [expandedRepositories, setExpandedRepositories] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const [collapsedTreeDirs, setCollapsedTreeDirs] = useState<Record<string, ReadonlySet<string>>>(
    {}
  )
  const normalizedFilter = filterQuery.trim().toLowerCase()

  const groups = useMemo(
    () => buildNestedRepositoryGroups({ repositories, statuses, normalizedFilter }),
    [normalizedFilter, repositories, statuses]
  )

  const {
    pendingDiscard,
    requestDiscardEntry,
    requestDiscardRepository,
    requestDiscardFolder,
    cancelDiscard,
    confirmDiscard
  } = useNestedRepositoryDiscard({ worktreeId, worktreePath, statuses, indexPaths })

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
    (
      repositoryPath: string,
      filePaths: readonly string[],
      action: NestedRepositoryIndexAction,
      options?: { scope?: GitStageWorktreeScope }
    ) => {
      void indexPaths(repositoryPath, filePaths, action, options).catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : String(error))
      })
    },
    [indexPaths]
  )

  const openEntry = useCallback(
    (repository: NestedRepository, entry: GitStatusEntry) =>
      openNestedRepositoryEntry(worktreeId, worktreePath, repository, entry),
    [worktreeId, worktreePath]
  )

  const toggleTreeDir = useCallback((repositoryPath: string, key: string) => {
    setCollapsedTreeDirs((previous) => toggleCollapsedTreeDir(previous, repositoryPath, key))
  }, [])

  const selectionRows = useMemo(
    () =>
      buildNestedSelectionRows({
        groups,
        viewMode,
        collapsedSections,
        collapsedRepositories,
        expandedRepositories,
        collapsedTreeDirs,
        entriesPerRepositoryLimit: ENTRIES_PER_REPOSITORY_LIMIT
      }),
    [
      collapsedRepositories,
      collapsedSections,
      collapsedTreeDirs,
      expandedRepositories,
      groups,
      viewMode
    ]
  )
  const { selectedKeys, handleSelect, handleContextMenu, clearSelection } =
    useNestedRepositorySelection({ rows: selectionRows, onOpen: openEntry })
  const { stageableCount, unstageableCount, isExecuting, stageSelected, unstageSelected } =
    useNestedRepositoryBulkActions({ rows: selectionRows, selectedKeys, indexPaths })
  const {
    expandedKeys: expandedSubmoduleKeys,
    states: submoduleStates,
    toggle: toggleSubmodule,
    reloadExpanded: reloadSubmodules
  } = useNestedRepositorySubmodules({ enabled, rootPath: worktreePath })
  const refreshWithSubmodules = useCallback(() => {
    reloadSubmodules()
    refresh()
  }, [refresh, reloadSubmodules])

  const handleResolveConflict = useCallback(
    (repository: NestedRepository, entry: GitStatusEntry, resolution: ConflictResolution) => {
      void resolveConflict(repository.path, entry.path, resolution).catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : String(error))
      })
    },
    [resolveConflict]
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
        <Button variant="ghost" size="xs" onClick={refreshWithSubmodules}>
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
                onClick={refreshWithSubmodules}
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
      {selectedKeys.size > 0 && (
        <BulkActionBar
          position="inline"
          selectedCount={selectedKeys.size}
          stageableCount={stageableCount}
          unstageableCount={unstageableCount}
          onStage={stageSelected}
          onUnstage={unstageSelected}
          onClear={clearSelection}
          isExecuting={isExecuting}
        />
      )}
      {!collapsedSections && (
        <div className="flex flex-col">
          {groups.map((group) => (
            <NestedRepositoryGroupSection
              key={group.repository.path}
              worktreeId={worktreeId}
              group={group}
              statusEntries={statuses[group.repository.path]?.status?.entries ?? []}
              isCollapsed={collapsedRepositories.has(group.repository.path)}
              isExpanded={expandedRepositories.has(group.repository.path)}
              entriesPerRepositoryLimit={ENTRIES_PER_REPOSITORY_LIMIT}
              viewMode={viewMode}
              filterActive={normalizedFilter !== ''}
              selectedKeys={selectedKeys}
              expandedSubmoduleKeys={expandedSubmoduleKeys}
              submoduleStates={submoduleStates}
              collapsedTreeDirs={
                collapsedTreeDirs[group.repository.path] ?? EMPTY_COLLAPSED_TREE_DIRS
              }
              onToggleTreeDir={(key) => toggleTreeDir(group.repository.path, key)}
              onToggleRepository={toggleRepository}
              onToggleAllEntries={toggleAllEntries}
              onSelectEntry={handleSelect}
              onOpenEntry={openEntry}
              onIndex={handleIndex}
              onDiscardEntry={requestDiscardEntry}
              onDiscardRepository={requestDiscardRepository}
              onResolveConflict={handleResolveConflict}
              onContextMenu={handleContextMenu}
              onToggleSubmodule={toggleSubmodule}
              onRequestDiscardPaths={requestDiscardFolder}
              onCommit={commit}
              onPush={push}
              onGenerateCommitMessage={generateCommitMessage}
              onCancelGenerateCommitMessage={cancelGenerateCommitMessage}
            />
          ))}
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
      <SourceControlDiscardDialog
        pendingDiscard={
          pendingDiscard
            ? pendingDiscard.kind === 'entry'
              ? { kind: 'entry', entry: pendingDiscard.entry }
              : pendingDiscard.kind === 'folder'
                ? {
                    kind: 'folder',
                    label: pendingDiscard.label,
                    paths: pendingDiscard.paths
                  }
                : {
                    kind: 'repository',
                    label: pendingDiscard.repository.relativePath,
                    paths: pendingDiscard.paths
                  }
            : null
        }
        onCancel={cancelDiscard}
        onConfirm={confirmDiscard}
      />
    </section>
  )
}
