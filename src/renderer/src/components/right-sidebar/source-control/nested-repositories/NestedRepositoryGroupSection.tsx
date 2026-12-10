import { Fragment, useMemo, useState } from 'react'
import { ChevronDown, Minus, Plus, Undo2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { cn } from '@/lib/class-names'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { NestedRepositoryIndexAction } from '../../../../../../shared/git/status/nested-repository-status-types'
import type { ConflictResolution } from '../../../../../../shared/source-control/listing/source-control-entry-actions'
import { getUnstageAllPaths } from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import { flattenSourceControlTree } from '../../../../../../shared/source-control/listing/source-control-tree'
import type { SourceControlViewMode } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import { ActionButton } from '../listing/action-button'
import { getSourceControlDirectoryActionPaths } from '../listing/directory-action-paths'
import { SourceControlTreeDirectoryRow } from '../listing/tree-directory-rows'
import {
  NestedRepositoryCommitControl,
  type NestedCommitMessageGenerationResult
} from './NestedRepositoryCommitControl'
import { NestedRepositoryEntryRow } from './NestedRepositoryEntryRow'
import { NestedRepositorySubmoduleRows } from './NestedRepositorySubmoduleRows'
import type { NestedRepository, NestedRepositoryGroup } from './nested-repository-scan'
import { buildNestedRepositoryTree } from './nested-repository-tree'
import { nestedSelectionKey } from './use-nested-repository-selection'
import { nestedSubmoduleKey, type NestedSubmoduleState } from './use-nested-repository-submodules'

/** Header actions stay hidden until hover, matching the main file list's row affordances. */
const HEADER_ACTION_CLASS =
  'opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100'

/** One nested repository: its header actions, changed files, and the show-all toggle. */
export function NestedRepositoryGroupSection({
  worktreeId,
  group,
  statusEntries,
  isCollapsed,
  isExpanded,
  entriesPerRepositoryLimit,
  viewMode,
  filterActive,
  selectedKeys,
  expandedSubmoduleKeys,
  submoduleStates,
  onToggleRepository,
  onToggleAllEntries,
  onSelectEntry,
  onOpenEntry,
  onIndex,
  onDiscardEntry,
  onDiscardRepository,
  onResolveConflict,
  onContextMenu,
  onToggleSubmodule,
  onRequestDiscardPaths,
  onCommit,
  onPush,
  onGenerateCommitMessage,
  onCancelGenerateCommitMessage
}: {
  worktreeId: string
  group: NestedRepositoryGroup
  /** The unfiltered status rows header actions operate on. */
  statusEntries: readonly GitStatusEntry[]
  isCollapsed: boolean
  isExpanded: boolean
  entriesPerRepositoryLimit: number
  viewMode: SourceControlViewMode
  /** Folder rows keep showing while filtering, but their bulk actions would cover only the filter. */
  filterActive: boolean
  selectedKeys: ReadonlySet<string>
  expandedSubmoduleKeys: ReadonlySet<string>
  submoduleStates: Record<string, NestedSubmoduleState>
  onToggleRepository: (repositoryPath: string) => void
  onToggleAllEntries: (repositoryPath: string) => void
  onSelectEntry: (
    event: React.MouseEvent,
    repository: NestedRepository,
    entry: GitStatusEntry
  ) => void
  onOpenEntry: (repository: NestedRepository, entry: GitStatusEntry) => void
  onIndex: (
    repositoryPath: string,
    filePaths: readonly string[],
    action: NestedRepositoryIndexAction
  ) => void
  onDiscardEntry: (repository: NestedRepository, entry: GitStatusEntry) => void
  onDiscardRepository: (repository: NestedRepository) => void
  onResolveConflict: (
    repository: NestedRepository,
    entry: GitStatusEntry,
    resolution: ConflictResolution
  ) => void
  onContextMenu: (repository: NestedRepository, entry: GitStatusEntry) => void
  onToggleSubmodule: (repository: NestedRepository, entry: GitStatusEntry) => void
  onRequestDiscardPaths: (
    repository: NestedRepository,
    paths: readonly string[],
    label: string
  ) => void
  onCommit: (
    repositoryPath: string,
    message: string
  ) => Promise<{ success: boolean; error?: string }>
  onPush: (repositoryPath: string) => Promise<void>
  onGenerateCommitMessage: (repositoryPath: string) => Promise<NestedCommitMessageGenerationResult>
  onCancelGenerateCommitMessage: (repositoryPath: string) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const repositoryPath = group.repository.path
  const [collapsedTreeDirs, setCollapsedTreeDirs] = useState<ReadonlySet<string>>(() => new Set())
  const visibleEntries =
    isExpanded || group.entries.length <= entriesPerRepositoryLimit
      ? group.entries
      : group.entries.slice(0, entriesPerRepositoryLimit)
  const treeNodes = useMemo(
    () => (viewMode === 'tree' ? buildNestedRepositoryTree(repositoryPath, group.entries) : []),
    [viewMode, repositoryPath, group.entries]
  )
  const visibleTreeNodes = useMemo(
    () => flattenSourceControlTree(treeNodes, collapsedTreeDirs),
    [treeNodes, collapsedTreeDirs]
  )
  const toggleTreeDir = (key: string): void => {
    setCollapsedTreeDirs((previous) => {
      const next = new Set(previous)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })
  }
  const renderEntryRow = (entry: GitStatusEntry, depth?: number): React.JSX.Element => {
    const submoduleKey = nestedSubmoduleKey(repositoryPath, entry.path)
    const submoduleExpansion = entry.submodule
      ? {
          isExpanded: expandedSubmoduleKeys.has(submoduleKey),
          onToggle: () => onToggleSubmodule(group.repository, entry)
        }
      : undefined
    return (
      <Fragment key={`${entry.area}:${entry.path}`}>
        <NestedRepositoryEntryRow
          worktreeId={worktreeId}
          repository={group.repository}
          entry={entry}
          selected={selectedKeys.has(nestedSelectionKey(group.repository, entry))}
          onSelect={onSelectEntry}
          onOpen={onOpenEntry}
          onIndex={onIndex}
          onDiscard={onDiscardEntry}
          onResolveConflict={onResolveConflict}
          onContextMenu={onContextMenu}
          submoduleExpansion={submoduleExpansion}
          depth={depth}
        />
        {submoduleExpansion?.isExpanded && (
          <NestedRepositorySubmoduleRows
            worktreeId={worktreeId}
            repository={group.repository}
            submodulePath={entry.path}
            state={submoduleStates[submoduleKey]}
            onOpenEntry={onOpenEntry}
            onContextMenu={onContextMenu}
          />
        )}
      </Fragment>
    )
  }
  return (
    <section data-testid="nested-repository-group">
      <div className="group flex items-center gap-1 rounded-md pr-2 hover:bg-accent">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pl-2 text-left"
          onClick={() => onToggleRepository(repositoryPath)}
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
            <span className="truncate text-2xs text-muted-foreground">{group.branch}</span>
          ) : null}
          {!group.error && (
            <span className="ml-auto shrink-0 text-2xs tabular-nums text-muted-foreground">
              {group.didHitLimit ? `${group.entries.length}+` : group.entries.length}
            </span>
          )}
        </button>
        {!group.error && (
          <div className="flex shrink-0 items-center gap-1">
            {group.discardableCount > 0 && (
              <span className={HEADER_ACTION_CLASS}>
                <ActionButton
                  icon={Undo2}
                  title={t('auto.components.right.sidebar.SourceControl.ce41708855', 'Discard all')}
                  onClick={() => onDiscardRepository(group.repository)}
                />
              </span>
            )}
            {group.pendingCount > 0 && (
              <span className={HEADER_ACTION_CLASS}>
                <ActionButton
                  icon={Plus}
                  title={t(
                    'auto.components.right.sidebar.SourceControl.nestedRepositoryStageAll',
                    'Stage all changes'
                  )}
                  onClick={() =>
                    onIndex(
                      repositoryPath,
                      statusEntries
                        .filter((entry) => entry.area !== 'staged')
                        .map((entry) => entry.path),
                      'stage'
                    )
                  }
                />
              </span>
            )}
            {group.stagedCount > 0 && (
              <span className={HEADER_ACTION_CLASS}>
                <ActionButton
                  icon={Minus}
                  title={t('auto.components.right.sidebar.SourceControl.9339382454', 'Unstage all')}
                  onClick={() =>
                    onIndex(repositoryPath, getUnstageAllPaths(statusEntries), 'unstage')
                  }
                />
              </span>
            )}
            {group.stagedCount > 0 && (
              <NestedRepositoryCommitControl
                worktreeId={worktreeId}
                repositoryPath={repositoryPath}
                stagedCount={group.stagedCount}
                canPush={group.branch !== null}
                onCommit={onCommit}
                onPush={onPush}
                onGenerate={onGenerateCommitMessage}
                onCancelGenerate={onCancelGenerateCommitMessage}
              />
            )}
          </div>
        )}
      </div>
      {!isCollapsed &&
        !group.error &&
        (viewMode === 'tree' ? (
          <ul>
            {visibleTreeNodes.map((node) => {
              if (node.type === 'directory') {
                return (
                  <li key={node.key}>
                    <SourceControlTreeDirectoryRow
                      node={node}
                      actionPaths={getSourceControlDirectoryActionPaths(node)}
                      hideBulkActions={filterActive}
                      isExecutingBulk={false}
                      isCollapsed={collapsedTreeDirs.has(node.key)}
                      onToggle={() => toggleTreeDir(node.key)}
                      onRequestDiscardPaths={(_area, paths) =>
                        onRequestDiscardPaths(
                          group.repository,
                          paths,
                          `${group.repository.relativePath}/${node.path}`
                        )
                      }
                      onStagePaths={async (paths) => {
                        onIndex(repositoryPath, paths, 'stage')
                      }}
                      onUnstagePaths={async (paths) => {
                        onIndex(repositoryPath, paths, 'unstage')
                      }}
                    />
                  </li>
                )
              }
              return renderEntryRow(node.entry, node.depth)
            })}
          </ul>
        ) : (
          <ul>{visibleEntries.map((entry) => renderEntryRow(entry))}</ul>
        ))}
      {!isCollapsed &&
        !group.error &&
        viewMode === 'list' &&
        group.entries.length > entriesPerRepositoryLimit && (
          <button
            type="button"
            className="w-full py-1 pl-7 pr-2 text-left text-2xs text-muted-foreground hover:text-foreground"
            onClick={() => onToggleAllEntries(repositoryPath)}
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
}
