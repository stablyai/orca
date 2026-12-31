import React from 'react'
import { ChevronDown, PanelLeftClose } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { HorizontalCollapse } from '@/components/ui/collapse'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { FileTypeIcon, FolderIcon } from '@/components/icons/FileTypeIcon'
import { cn } from '@/lib/class-names'
import {
  buildSourceControlTree,
  compactSourceControlTree,
  flattenSourceControlTree,
  type SourceControlTreeNode
} from '#shared/source-control/listing/source-control-tree'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import type { ConflictReviewEntry } from '#shared/editor/views/editor-tab-view-types'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import { useTranslate } from '@/i18n/use-translate'

type ConflictReviewTreeEntry = ConflictReviewEntry & {
  liveEntry?: GitStatusEntry
}

type ConflictReviewTreeNode = SourceControlTreeNode<ConflictReviewTreeEntry, 'conflict-review'>

const CONFLICT_REVIEW_TREE_INDENT_PX = 12
const CONFLICT_REVIEW_DIRECTORY_PADDING_PX = 8
const CONFLICT_REVIEW_FILE_PADDING_PX = 20
// Status badges need one extra pixel beyond the directory rows’ 24px height.
const CONFLICT_REVIEW_ROW_HEIGHT_PX = 25

const getConflictRowKey = (node: ConflictReviewTreeNode): string => node.key

function buildConflictReviewRows(
  entries: readonly ConflictReviewTreeEntry[],
  collapsedDirectoryKeys: ReadonlySet<string>
): ConflictReviewTreeNode[] {
  const roots = compactSourceControlTree(buildSourceControlTree('conflict-review', [...entries]))
  return flattenSourceControlTree(roots, collapsedDirectoryKeys)
}

export function ConflictReviewFileTree(props: {
  entries: readonly ConflictReviewTreeEntry[]
  collapsed: boolean
  onCollapsedChange: (collapsed: boolean) => void
  selectedPath: string | null
  onOpenEntry: (entry: GitStatusEntry) => void
}): React.JSX.Element {
  const [collapsedDirectoryKeys, setCollapsedDirectoryKeys] = React.useState<Set<string>>(
    () => new Set()
  )
  const toggleDirectory = React.useCallback((key: string) => {
    setCollapsedDirectoryKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })
  }, [])

  return (
    <HorizontalCollapse open={!props.collapsed} className="min-h-0" innerClassName="flex min-h-0">
      <ConflictReviewFileTreePanel
        entries={props.entries}
        onCollapsedChange={props.onCollapsedChange}
        selectedPath={props.selectedPath}
        onOpenEntry={props.onOpenEntry}
        collapsedDirectoryKeys={collapsedDirectoryKeys}
        onToggleDirectory={toggleDirectory}
      />
    </HorizontalCollapse>
  )
}

function ConflictReviewFileTreePanel({
  entries,
  onCollapsedChange,
  selectedPath,
  onOpenEntry,
  collapsedDirectoryKeys,
  onToggleDirectory
}: {
  entries: readonly ConflictReviewTreeEntry[]
  onCollapsedChange: (collapsed: boolean) => void
  selectedPath: string | null
  onOpenEntry: (entry: GitStatusEntry) => void
  collapsedDirectoryKeys: ReadonlySet<string>
  onToggleDirectory: (key: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const rows = React.useMemo(
    () => buildConflictReviewRows(entries, collapsedDirectoryKeys),
    [collapsedDirectoryKeys, entries]
  )
  // Use state: a ref is unattached when the virtualizer first observes.
  const [listScrollElement, setListScrollElement] = React.useState<HTMLDivElement | null>(null)

  return (
    <aside className="flex w-72 shrink-0 flex-col border-r border-border bg-background">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1.5">
        <div className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
          {t('auto.components.editor.ConflictReviewFileTree.99496bab6e', 'Files')}
        </div>
        <div className="flex items-center gap-2">
          <div className="text-[11px] text-muted-foreground tabular-nums">{entries.length}</div>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t(
                  'auto.components.editor.ConflictReviewFileTree.a54551c5a6',
                  'Collapse file tree'
                )}
                onClick={() => onCollapsedChange(true)}
              >
                <PanelLeftClose className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {t('auto.components.editor.ConflictReviewFileTree.a54551c5a6', 'Collapse file tree')}
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
      <div ref={setListScrollElement} className="min-h-0 flex-1 overflow-auto py-1 scrollbar-sleek">
        {rows.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground">
            {t(
              'auto.components.editor.ConflictReviewFileTree.3449521a8c',
              'No conflicts in this snapshot.'
            )}
          </div>
        ) : (
          <VirtualizedList
            rows={rows}
            scrollElement={listScrollElement}
            estimateRowHeightPx={CONFLICT_REVIEW_ROW_HEIGHT_PX}
            getRowKey={getConflictRowKey}
            renderRow={(node) => (
              <ConflictReviewFileTreeRow
                key={node.key}
                node={node}
                isCollapsed={collapsedDirectoryKeys.has(node.key)}
                isSelected={node.type === 'file' && node.entry.path === selectedPath}
                onToggleDirectory={onToggleDirectory}
                onOpenEntry={onOpenEntry}
              />
            )}
          />
        )}
      </div>
    </aside>
  )
}

function ConflictReviewFileTreeRow({
  node,
  isCollapsed,
  isSelected,
  onToggleDirectory,
  onOpenEntry
}: {
  node: ConflictReviewTreeNode
  isCollapsed: boolean
  isSelected: boolean
  onToggleDirectory: (key: string) => void
  onOpenEntry: (entry: GitStatusEntry) => void
}): React.JSX.Element {
  const t = useTranslate()
  if (node.type === 'directory') {
    return (
      <button
        type="button"
        className="group flex w-full items-center gap-1 py-1 pr-3 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground"
        style={{
          paddingLeft: `${node.depth * CONFLICT_REVIEW_TREE_INDENT_PX + CONFLICT_REVIEW_DIRECTORY_PADDING_PX}px`
        }}
        onClick={() => onToggleDirectory(node.key)}
        aria-expanded={!isCollapsed}
      >
        <ChevronDown
          className={cn('size-3 shrink-0 transition-transform', isCollapsed && '-rotate-90')}
        />
        <FolderIcon folderPath={node.name} open={!isCollapsed} className="size-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{node.name}</span>
        <span className="w-4 shrink-0 text-center text-[10px] font-bold tabular-nums text-muted-foreground/80">
          {node.fileCount}
        </span>
      </button>
    )
  }
  const liveEntry = node.entry.liveEntry
  const isStillUnresolved = liveEntry?.conflictStatus === 'unresolved'

  return (
    <button
      type="button"
      className={cn(
        'group flex w-full min-w-0 cursor-pointer items-center gap-1 py-1 pr-3 text-left text-xs transition-colors hover:bg-accent/40 disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent',
        isSelected && 'bg-accent/60 text-accent-foreground hover:bg-accent/70'
      )}
      style={{
        paddingLeft: `${node.depth * CONFLICT_REVIEW_TREE_INDENT_PX + CONFLICT_REVIEW_FILE_PADDING_PX}px`
      }}
      disabled={!liveEntry}
      title={node.entry.path}
      onClick={() => {
        if (liveEntry) {
          onOpenEntry(liveEntry)
        }
      }}
    >
      {React.createElement(FileTypeIcon, {
        filePath: node.entry.path,
        className: cn('size-3.5 shrink-0', isStillUnresolved && 'text-destructive')
      })}
      <span className="min-w-0 flex-1 truncate">
        <span className="text-foreground">{node.name}</span>
      </span>
      <span
        className={cn(
          'ml-1 shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold',
          isStillUnresolved
            ? 'bg-destructive/12 text-destructive'
            : 'bg-muted text-muted-foreground'
        )}
      >
        {isStillUnresolved
          ? t('auto.components.editor.ConflictReviewFileTree.69d4e210bb', 'Unresolved')
          : liveEntry
            ? t('auto.components.editor.ConflictReviewFileTree.8528a5eaf5', 'Resolved')
            : t('auto.components.editor.ConflictReviewFileTree.496e28a932', 'Gone')}
      </span>
    </button>
  )
}
