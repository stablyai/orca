import { useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import type { WorkspaceSpaceWorktree } from '#shared/workspace-disk-space/workspace-space-types'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { FileTypeIcon } from '../../../icons/FileTypeIcon'
import { VirtualizedList } from '../../../ui/virtualized-list'
import { Badge } from '../../../ui/badge'
import { Input } from '../../../ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '../../../ui/popover'
import { STATUS_COLORS } from '../../../../lib/source-control/paths/git-path-decoration'
import { STATUS_LABELS } from '#shared/git/status/git-status-labels'
import { DiffLineCounts } from '../../../right-sidebar/source-control/listing/diff-line-counts'
import { openWorkspaceSpaceChange } from './workspace-space-open-change'
import { useTranslate } from '@/i18n/use-translate'

export function WorkspaceSpaceChanges({
  worktree,
  entries,
  fileCount,
  canOpen
}: {
  worktree: WorkspaceSpaceWorktree
  entries: readonly GitStatusEntry[]
  fileCount: number
  canOpen: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const rows = useMemo(() => {
    const words = toSearchWords(query)
    if (words.length === 0) {
      return entries
    }
    return entries.filter((entry) => {
      const path = foldSearchText(entry.path)
      return words.every((word) => includesComposedSearchText(path, word))
    })
  }, [entries, query])
  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) {
          setQuery('')
        }
      }}
    >
      <PopoverTrigger asChild>
        <Badge variant="outline" asChild>
          <button
            type="button"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            {t('workspaceSpace.changes.count', 'Changed files ({{count}})', {
              count: fileCount
            })}
            <ChevronRight />
          </button>
        </Badge>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[min(32rem,calc(100vw-2rem))]"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <div className="space-y-2 border-b border-border p-3">
          <div className="truncate text-sm font-semibold">{worktree.displayName}</div>
          <p className="text-xs text-muted-foreground">
            {t(
              'workspaceSpace.changes.description',
              'Uncommitted files · Click a file to view its changes in Orca.'
            )}
          </p>
          <Input
            aria-label={t('workspaceSpace.changes.search', 'Filter changed files')}
            placeholder={t('workspaceSpace.changes.search', 'Filter changed files')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <div ref={setScrollElement} className="max-h-72 overflow-y-auto scrollbar-sleek">
          <VirtualizedList
            rows={rows}
            scrollElement={scrollElement}
            estimateRowHeightPx={36}
            getRowKey={(entry) => `${entry.area}:${entry.path}`}
            announceListPosition
            renderRow={(entry) => (
              <button
                key={`${entry.area}:${entry.path}`}
                type="button"
                disabled={!canOpen}
                onClick={() => openWorkspaceSpaceChange(worktree, entry)}
                className="flex min-h-9 w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50"
              >
                <FileTypeIcon
                  filePath={entry.path}
                  className="size-3.5 shrink-0"
                  style={{ color: STATUS_COLORS[entry.status] }}
                />
                <span
                  className="min-w-0 flex-1 truncate"
                  title={entry.oldPath ? `${entry.oldPath} → ${entry.path}` : entry.path}
                >
                  {entry.path}
                </span>
                <DiffLineCounts added={entry.added} removed={entry.removed} />
                <span className="shrink-0 text-muted-foreground">
                  {entry.conflictStatus === 'unresolved'
                    ? t('workspaceSpace.changes.conflict', 'Conflict')
                    : entry.area === 'staged'
                      ? t('workspaceSpace.changes.staged', 'Staged')
                      : entry.area === 'untracked'
                        ? t('workspaceSpace.changes.untracked', 'Untracked')
                        : t('workspaceSpace.changes.unstaged', 'Unstaged')}
                </span>
                <span style={{ color: STATUS_COLORS[entry.status] }}>
                  {STATUS_LABELS[entry.status]}
                </span>
              </button>
            )}
          />
          {rows.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">
              {t('workspaceSpace.changes.empty', 'No matching files.')}
            </p>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}
