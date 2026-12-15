import { memo, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Folder } from 'lucide-react'
import type {
  GitBranchChangeEntry,
  GitBranchCompareResult
} from '../../../../../../shared/git/diff/git-diff-compare-types'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { TaskFolderSourceControlRoute } from '@/runtime/source-control/git/runtime-task-folder-client'
import { TaskFolderInlineDiff } from './TaskFolderInlineDiff'

function LineCounts({
  added,
  removed
}: {
  added?: number
  removed?: number
}): React.JSX.Element | null {
  if (added === undefined || removed === undefined || (!added && !removed)) {
    return null
  }
  return (
    <span className="flex shrink-0 gap-1 font-mono text-2xs tabular-nums">
      {added > 0 && <span className="text-(--diff-added)">+{added}</span>}
      {removed > 0 && <span className="text-(--diff-removed)">−{removed}</span>}
    </span>
  )
}

export const TaskFolderCommitStats = memo(function TaskFolderCommitStats({
  comparison
}: {
  comparison: GitBranchCompareResult
}) {
  const t = useTranslate()
  const { commitsAhead } = comparison.summary
  const totals = comparison.entries.reduce(
    (acc, entry) => ({
      added: acc.added + (entry.added ?? 0),
      removed: acc.removed + (entry.removed ?? 0)
    }),
    { added: 0, removed: 0 }
  )
  return (
    <span className="flex shrink-0 flex-col items-end text-2xs tabular-nums text-muted-foreground">
      {!!commitsAhead && (
        <span>
          {t('sourceControl.multiRepo.ahead', '{{count}} ahead', { count: commitsAhead })}
        </span>
      )}
      <LineCounts {...totals} />
    </span>
  )
})

function groupByFolder(entries: GitBranchChangeEntry[]) {
  const groups = new Map<string, GitBranchChangeEntry[]>()
  for (const entry of entries) {
    const folder = entry.path.slice(0, Math.max(0, entry.path.lastIndexOf('/')))
    const group = groups.get(folder)
    if (group) {
      group.push(entry)
    } else {
      groups.set(folder, [entry])
    }
  }
  return [...groups]
}

export const TaskFolderCommittedChanges = memo(function TaskFolderCommittedChanges({
  route,
  root,
  comparison,
  diffRefresh
}: {
  route: TaskFolderSourceControlRoute
  root: string
  comparison: GitBranchCompareResult
  diffRefresh?: number
}) {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(true)
  const [open, setOpen] = useState<string | null>(null)
  const groups = useMemo(() => groupByFolder(comparison.entries), [comparison])
  const range = [comparison.summary.mergeBase, comparison.summary.headOid].join('..')
  return (
    <div>
      <button
        type="button"
        className="flex w-full items-center gap-1.5 py-1 pl-7 pr-3 text-2xs font-semibold uppercase tracking-wider text-muted-foreground hover:bg-accent"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        {t('sourceControl.multiRepo.committed', 'Committed')}
        <span className="tabular-nums">{comparison.entries.length}</span>
      </button>
      {expanded &&
        groups.map(([folder, entries]) => (
          <div key={folder}>
            {folder && (
              <div
                title={folder}
                className="flex items-center gap-1.5 py-1 pl-11 pr-3 text-xs text-muted-foreground"
              >
                <Folder className="size-3.5 shrink-0" />
                <span className="truncate">{folder}</span>
              </div>
            )}
            <ul>
              {entries.map((entry) => (
                <li key={entry.path}>
                  <button
                    type="button"
                    aria-expanded={entry.path === open}
                    title={entry.oldPath ? [entry.oldPath, entry.path].join(' → ') : entry.path}
                    className={cn(
                      'flex w-full items-center gap-1.5 py-1 pr-3 text-left text-xs hover:bg-accent',
                      folder ? 'pl-16' : 'pl-11',
                      entry.path === open && 'bg-accent/50'
                    )}
                    onClick={() => setOpen(open === entry.path ? null : entry.path)}
                  >
                    <FileTypeIcon filePath={entry.path} className="size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">
                      {entry.path.slice(entry.path.lastIndexOf('/') + 1)}
                    </span>
                    <LineCounts {...entry} />
                  </button>
                  {open === entry.path && (
                    <TaskFolderInlineDiff
                      key={JSON.stringify([range, diffRefresh])}
                      route={route}
                      root={root}
                      filePath={entry.path}
                      untracked={false}
                      committedRange={range}
                    />
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
    </div>
  )
})
