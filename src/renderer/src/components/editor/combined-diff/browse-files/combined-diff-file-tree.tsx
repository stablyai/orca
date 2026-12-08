import React from 'react'
import { Check, ListFilter, PanelLeftClose, Search } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { HorizontalCollapse } from '@/components/ui/collapse'
import { Input } from '@/components/ui/input'
import { animateListFold } from '@/components/ui/list-fold-transition'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  getCombinedDiffFileTreeEntriesMatchingStaticFilters,
  getEntryExtension,
  NO_EXTENSION_KEY
} from './combined-diff-file-tree-filter'
import type {
  CombinedDiffFileTreeEntry,
  CombinedDiffFileTreeMode
} from '../resolve-changes/combined-diff-section-identity'
import { CombinedDiffFileTreeRows } from './combined-diff-file-tree-rows'
import { useCombinedDiffFileTreeResize } from './use-combined-diff-file-tree-resize'
import { useTranslate } from '@/i18n/use-translate'
import {
  buildCombinedDiffBranchTreeRoots,
  buildCombinedDiffUncommittedTreeGroups,
  uncommittedAreaLabel,
  type CombinedDiffTreeGroup,
  type CombinedDiffTreeNode
} from './combined-diff-file-tree-model'
import { useCombinedDiffTreeViews } from './use-combined-diff-tree-views'

const EMPTY_UNCOMMITTED_TREE_GROUPS: CombinedDiffTreeGroup[] = []
const EMPTY_TREE_ROOTS: CombinedDiffTreeNode[] = []

type CombinedDiffFileTreeProps = {
  mode: CombinedDiffFileTreeMode
  worktreePath: string
  sourceWorkspaceId?: string
  entries: readonly CombinedDiffFileTreeEntry[]
  sectionIndexByKey: ReadonlyMap<string, number>
  activeSectionKey: string | null
  viewedSectionKeys: ReadonlySet<string>
  collapsed: boolean
  onCollapsedChange: (collapsed: boolean) => void
  onNavigate: (entry: CombinedDiffFileTreeEntry) => void
  /** Lets the combined diff collapse test sections along with the tree filter. */
  onHideTestFilesChange?: (hide: boolean) => void
}

type CombinedDiffFileTreeState = {
  collapsedDirectoryKeys: Set<string>
  query: string
  excludedExtensions: Set<string>
  includeViewed: boolean
  hideTestFiles: boolean
}

export function CombinedDiffFileTree(props: CombinedDiffFileTreeProps): React.JSX.Element | null {
  const [treeState, setTreeState] = React.useState<CombinedDiffFileTreeState>(() => ({
    collapsedDirectoryKeys: new Set(),
    query: '',
    excludedExtensions: new Set(),
    includeViewed: true,
    hideTestFiles: false
  }))

  return (
    <HorizontalCollapse open={!props.collapsed} className="min-h-0" innerClassName="flex min-h-0">
      <CombinedDiffFileTreePanel {...props} treeState={treeState} setTreeState={setTreeState} />
    </HorizontalCollapse>
  )
}

function CombinedDiffFileTreePanel({
  mode,
  worktreePath,
  sourceWorkspaceId,
  entries,
  sectionIndexByKey,
  activeSectionKey,
  viewedSectionKeys,
  onCollapsedChange,
  onNavigate,
  onHideTestFilesChange,
  treeState,
  setTreeState
}: CombinedDiffFileTreeProps & {
  treeState: CombinedDiffFileTreeState
  setTreeState: React.Dispatch<React.SetStateAction<CombinedDiffFileTreeState>>
}): React.JSX.Element {
  const t = useTranslate()
  const filterFilesLabel = t(
    'auto.components.editor.CombinedDiffFileTree.4cc7b83ffe',
    'Filter files...'
  )
  const { collapsedDirectoryKeys, query, excludedExtensions, includeViewed, hideTestFiles } =
    treeState
  // Use state so virtualized lists receive the scroller on their first mount.
  const [listScrollElement, setListScrollElement] = React.useState<HTMLDivElement | null>(null)
  const { handleResizeKeyDown, handleResizeStart, maxWidth, minWidth, treeRef, width } =
    useCombinedDiffFileTreeResize(false)
  const toggleDirectory = React.useCallback(
    (key: string) => {
      animateListFold(listScrollElement, () => {
        setTreeState((prev) => {
          const next = new Set(prev.collapsedDirectoryKeys)
          if (!next.delete(key)) {
            next.add(key)
          }
          return { ...prev, collapsedDirectoryKeys: next }
        })
      })
    },
    [listScrollElement, setTreeState]
  )

  const availableExtensions = React.useMemo(
    () => Array.from(new Set(entries.map(getEntryExtension))).sort(),
    [entries]
  )
  // Apply viewed/loading changes as an overlay without rebuilding path filters or tree structure.
  const structurallyFilteredEntries = React.useMemo(
    () =>
      getCombinedDiffFileTreeEntriesMatchingStaticFilters({
        entries,
        query,
        excludedExtensions,
        hideTestFiles
      }),
    [entries, excludedExtensions, hideTestFiles, query]
  )
  const toggleExtension = React.useCallback(
    (extension: string) => {
      setTreeState((prev) => {
        const next = new Set(prev.excludedExtensions)
        if (!next.delete(extension)) {
          next.add(extension)
        }
        return { ...prev, excludedExtensions: next }
      })
    },
    [setTreeState]
  )
  const resetFilters = React.useCallback(() => {
    setTreeState((prev) => ({
      ...prev,
      query: '',
      excludedExtensions: new Set(),
      includeViewed: true,
      hideTestFiles: false
    }))
    onHideTestFilesChange?.(false)
  }, [onHideTestFilesChange, setTreeState])
  const activeFilterCount =
    excludedExtensions.size +
    (includeViewed ? 0 : 1) +
    (hideTestFiles ? 1 : 0) +
    (query.trim().length > 0 ? 1 : 0)

  const uncommittedTreeGroups = React.useMemo(
    () =>
      mode === 'all' || mode === 'uncommitted'
        ? buildCombinedDiffUncommittedTreeGroups(structurallyFilteredEntries)
        : EMPTY_UNCOMMITTED_TREE_GROUPS,
    [mode, structurallyFilteredEntries]
  )
  const branchTreeRoots = React.useMemo(
    () =>
      mode === 'all' || mode === 'branch' || mode === 'commit'
        ? buildCombinedDiffBranchTreeRoots(mode, structurallyFilteredEntries)
        : EMPTY_TREE_ROOTS,
    [mode, structurallyFilteredEntries]
  )
  const { uncommittedViewsByArea, branchView } = useCombinedDiffTreeViews({
    uncommittedTreeGroups,
    branchTreeRoots,
    collapsedDirectoryKeys,
    includeViewed,
    mode,
    viewedSectionKeys
  })
  const visibleEntryCount = includeViewed
    ? structurallyFilteredEntries.length
    : branchView.count +
      Array.from(uncommittedViewsByArea.values()).reduce((count, view) => count + view.count, 0)

  const sharedRowProps = {
    mode,
    worktreePath,
    sourceWorkspaceId,
    activeSectionKey,
    sectionIndexByKey,
    collapsedDirectoryKeys,
    scrollElement: listScrollElement,
    onToggleDirectory: toggleDirectory,
    onNavigate
  }

  return (
    // Bound height so the file list owns overflow; useSidebarResize owns width to prevent rerenders snapping an active drag.
    <aside
      ref={treeRef}
      className="relative flex min-h-0 shrink-0 flex-col overflow-hidden border-r border-border bg-background"
    >
      <div className="sticky top-0 z-20 shrink-0 bg-background">
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
            {t('auto.components.editor.CombinedDiffFileTree.481e63ca52', 'Files')}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t(
              'auto.components.editor.CombinedDiffFileTree.21783df79f',
              'Collapse file tree'
            )}
            onClick={() => onCollapsedChange(true)}
          >
            <PanelLeftClose className="size-3.5" />
          </Button>
        </div>
        <div className="flex items-center gap-2 border-b border-border px-2 py-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setTreeState((prev) => ({ ...prev, query: event.target.value }))}
              aria-label={filterFilesLabel}
              placeholder={filterFilesLabel}
              className="h-8 pl-7 text-xs"
            />
          </div>
          <Popover>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label={t(
                  'auto.components.editor.CombinedDiffFileTree.cd0e0ed79e',
                  'Filter diff files'
                )}
                className={cn(activeFilterCount > 0 && 'border-foreground/30 text-foreground')}
              >
                <ListFilter className="size-3.5" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" side="bottom" sideOffset={6} className="w-56 p-0">
              <div className="border-b border-border px-3 py-2 text-xs font-semibold text-foreground">
                {t('auto.components.editor.CombinedDiffFileTree.c00020f081', 'File extensions')}
              </div>
              <div className="max-h-60 overflow-auto py-1 scrollbar-sleek">
                {availableExtensions.map((extension) => {
                  const checked = !excludedExtensions.has(extension)
                  return (
                    <button
                      key={extension}
                      type="button"
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground"
                      onClick={() => toggleExtension(extension)}
                    >
                      <Check
                        className={cn('size-3.5 shrink-0', checked ? 'opacity-100' : 'opacity-0')}
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {extension === NO_EXTENSION_KEY
                          ? t(
                              'auto.components.editor.CombinedDiffViewer.noExtension',
                              '(no extension)'
                            )
                          : extension}
                      </span>
                    </button>
                  )
                })}
              </div>
              <div className="border-t border-border py-1">
                <button
                  type="button"
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground"
                  onClick={() =>
                    setTreeState((prev) => ({ ...prev, includeViewed: !prev.includeViewed }))
                  }
                >
                  <Check
                    className={cn('size-3.5 shrink-0', includeViewed ? 'opacity-100' : 'opacity-0')}
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {t('auto.components.editor.CombinedDiffFileTree.be119cb9d1', 'Viewed files')}
                  </span>
                </button>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground"
                  aria-pressed={!hideTestFiles}
                  onClick={() => {
                    setTreeState((prev) => ({ ...prev, hideTestFiles: !hideTestFiles }))
                    onHideTestFilesChange?.(!hideTestFiles)
                  }}
                >
                  <Check
                    className={cn('size-3.5 shrink-0', hideTestFiles ? 'opacity-0' : 'opacity-100')}
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {t('auto.components.editor.CombinedDiffFileTree.testFiles', 'Test files')}
                  </span>
                </button>
                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    className="w-full px-3 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    onClick={resetFilters}
                  >
                    {t('auto.components.editor.CombinedDiffFileTree.eafe1aeb53', 'Reset filters')}
                  </button>
                )}
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </div>
      <div
        ref={setListScrollElement}
        data-list-fold-viewport=""
        className="min-h-0 flex-1 overflow-auto py-1 scrollbar-sleek"
      >
        {visibleEntryCount === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground">
            {t(
              'auto.components.editor.CombinedDiffFileTree.f984289373',
              'No files match the current filters.'
            )}
          </div>
        ) : mode === 'all' || mode === 'uncommitted' ? (
          <>
            {uncommittedTreeGroups.map((group) => {
              const view = uncommittedViewsByArea.get(group.area)
              if (!view || view.rows.length === 0) {
                return null
              }
              return (
                <div key={group.area} className="py-1">
                  <div
                    data-list-fold-key={`group:${group.area}`}
                    className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground"
                  >
                    {uncommittedAreaLabel(group.area, t)}
                  </div>
                  <CombinedDiffFileTreeRows
                    rows={view.rows}
                    visibleFileCounts={view.visibleFileCounts}
                    {...sharedRowProps}
                  />
                </div>
              )
            })}
            {mode === 'all' && branchView.rows.length > 0 ? (
              <div className="py-1">
                <div
                  data-list-fold-key="group:branch"
                  className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground"
                >
                  {t('auto.components.editor.CombinedDiffFileTree.39b6b9e4e4', 'Committed')}
                </div>
                <CombinedDiffFileTreeRows
                  rows={branchView.rows}
                  visibleFileCounts={branchView.visibleFileCounts}
                  {...sharedRowProps}
                />
              </div>
            ) : null}
          </>
        ) : (
          <CombinedDiffFileTreeRows
            rows={branchView.rows}
            visibleFileCounts={branchView.visibleFileCounts}
            {...sharedRowProps}
          />
        )}
      </div>
      <div
        role="separator"
        aria-label={t(
          'auto.components.editor.CombinedDiffFileTree.resizeFileTree',
          'Resize file tree'
        )}
        aria-orientation="vertical"
        aria-valuemax={Math.round(maxWidth)}
        aria-valuemin={Math.round(minWidth)}
        aria-valuenow={Math.round(width)}
        tabIndex={0}
        className="group absolute inset-y-0 right-0 z-30 w-1 cursor-col-resize outline-none focus-visible:ring-1 focus-visible:ring-ring"
        onMouseDown={handleResizeStart}
        onKeyDown={handleResizeKeyDown}
      >
        {/* Why: the aside clips the focus ring, so the divider line carries the focus state too. */}
        <div className="ml-auto h-full w-px bg-transparent transition-colors group-hover:bg-ring/50 group-active:bg-ring group-focus-visible:bg-ring" />
      </div>
    </aside>
  )
}
