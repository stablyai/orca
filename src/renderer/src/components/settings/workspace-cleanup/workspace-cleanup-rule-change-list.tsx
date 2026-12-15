import { Folder, Pin } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { formatBytes } from '../../../../../shared/text/format-bytes'
import { folderIdOfSelector } from '../../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceCleanupPreviewRow } from '../../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { workspaceCleanupRowKey } from './workspace-cleanup-workspace-line'
import { WorkspaceCleanupReasonChip } from './workspace-cleanup-reason-chip'

type DialogListEntry =
  | { kind: 'folder'; folderKey: string; rows: WorkspaceCleanupPreviewRow[] }
  | { kind: 'solo'; row: WorkspaceCleanupPreviewRow }

function groupDialogRows(rows: readonly WorkspaceCleanupPreviewRow[]): DialogListEntry[] {
  const byFolder = new Map<string, WorkspaceCleanupPreviewRow[]>()
  for (const row of rows) {
    if (!row.folderKey) {
      continue
    }
    const list = byFolder.get(row.folderKey)
    if (list) {
      list.push(row)
    } else {
      byFolder.set(row.folderKey, [row])
    }
  }
  const emitted = new Set<string>()
  const entries: DialogListEntry[] = []
  for (const row of rows) {
    const group = row.folderKey ? byFolder.get(row.folderKey) : undefined
    if (row.folderKey && group && group.length > 1) {
      if (!emitted.has(row.folderKey)) {
        emitted.add(row.folderKey)
        entries.push({ kind: 'folder', folderKey: row.folderKey, rows: group })
      }
    } else {
      entries.push({ kind: 'solo', row })
    }
  }
  return entries
}

function ConfirmWorkspaceRow({
  row,
  pinned,
  held,
  confirming,
  onToggleKeep,
  className
}: {
  row: WorkspaceCleanupPreviewRow
  pinned: boolean
  held: boolean
  confirming: boolean
  onToggleKeep: () => void
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const siblingHeld = !pinned && held
  return (
    <div
      className={cn(
        'grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-x-3 gap-y-1.5 px-3 py-2.5 max-sm:grid-cols-[minmax(0,1fr)_auto]',
        className
      )}
    >
      <div className="min-w-0">
        <div
          title={row.displayName}
          className={cn(
            'truncate text-sm font-medium',
            held ? 'text-muted-foreground' : 'text-foreground'
          )}
        >
          {row.displayName}
        </div>
        <div title={row.repoName} className="truncate text-xs text-muted-foreground">
          {row.repoName}
        </div>
        {row.evaluation.action === 'archive' && row.evaluation.localBranch ? (
          <div className="break-all text-xs text-muted-foreground">
            {t(
              'components.settings.workspaceCleanup.activity.retainedCommit',
              'Keep {{branch}} at {{commit}}',
              {
                branch: row.evaluation.localBranch.ref.slice('refs/heads/'.length),
                commit: row.evaluation.localBranch.head.slice(0, 12)
              }
            )}
          </div>
        ) : null}
      </div>
      <div className="shrink-0">
        {row.evaluation.action !== 'keep' ? (
          <WorkspaceCleanupReasonChip reason={row.evaluation.reason} prNumber={row.prNumber} />
        ) : null}
      </div>
      <span
        className={cn(
          'w-16 shrink-0 text-right text-xs tabular-nums',
          held
            ? 'text-muted-foreground/60 line-through decoration-muted-foreground/60'
            : 'text-muted-foreground'
        )}
      >
        {row.sizeBytes !== undefined ? formatBytes(row.sizeBytes) : ''}
      </span>
      <div className="flex min-w-24 shrink-0 justify-end">
        {siblingHeld ? (
          <span className="text-right text-xs text-muted-foreground">
            {t(
              'components.settings.workspaceCleanup.pinAndKeep.keptWithFolder',
              'Kept with folder'
            )}
          </span>
        ) : (
          <button
            type="button"
            aria-pressed={pinned}
            aria-describedby="cleanup-pin-note"
            aria-label={t(
              'components.settings.workspaceCleanup.pinAndKeep.named',
              'Pin and keep {{name}}',
              { name: row.displayName }
            )}
            disabled={confirming}
            onClick={onToggleKeep}
            className={cn(
              'inline-flex min-w-24 items-center justify-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50',
              pinned
                ? 'border-status-success-border bg-status-success-background text-status-success hover:bg-status-success-background/80'
                : 'border-border bg-background/70 text-foreground hover:bg-accent hover:text-accent-foreground'
            )}
          >
            <Pin className={cn('size-3 shrink-0', pinned && 'fill-current')} aria-hidden="true" />
            {pinned
              ? t('components.settings.workspaceCleanup.pinAndKeep.pinned', 'Pinned')
              : t('components.settings.workspaceCleanup.pinAndKeep.short', 'Pin & keep')}
          </button>
        )}
      </div>
    </div>
  )
}

/** Folder-clustered list of newly eligible workspaces inside the cleanup confirmation dialog. */
export function WorkspaceCleanupRuleChangeList({
  rows,
  kept,
  heldFolders,
  confirming,
  onToggleKeep
}: {
  rows: readonly WorkspaceCleanupPreviewRow[]
  kept: ReadonlySet<string>
  heldFolders: ReadonlySet<string | undefined>
  confirming: boolean
  onToggleKeep: (row: WorkspaceCleanupPreviewRow) => void
}): React.JSX.Element {
  const t = useTranslate()
  const folderWorkspaces = useAppStore(selectFolderWorkspaces)
  const entries = groupDialogRows(rows)
  const isHeld = (row: WorkspaceCleanupPreviewRow): boolean =>
    kept.has(workspaceCleanupRowKey(row)) ||
    (row.folderKey !== undefined && heldFolders.has(row.folderKey))
  const folderNameByKey = (folderKey: string): string | undefined => {
    const id = folderIdOfSelector(folderKey)
    return id ? folderWorkspaces.find((fw) => fw.id === id)?.name : undefined
  }

  return (
    <div role="list" className="max-h-72 space-y-2.5 overflow-y-auto pr-0.5 scrollbar-sleek">
      {entries.map((entry) => {
        if (entry.kind === 'folder') {
          const folderHeld = heldFolders.has(entry.folderKey)
          const folderName = folderNameByKey(entry.folderKey)
          return (
            <div
              key={entry.folderKey}
              role="listitem"
              className="overflow-hidden rounded-lg border border-border/70 bg-muted/35"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <Folder className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    {t(
                      'components.settings.workspaceCleanup.folderCluster.label',
                      'Folder workspace'
                    )}
                    {folderName ? (
                      <>
                        {' · '}
                        <strong className="font-medium text-foreground">{folderName}</strong>
                      </>
                    ) : null}
                  </span>
                </span>
                {folderHeld ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-status-success-border bg-status-success-background px-2 py-0.5 text-2xs font-medium text-status-success">
                    <span className="size-1.5 rounded-full bg-status-success" aria-hidden="true" />
                    {t(
                      'components.settings.workspaceCleanup.folderCluster.wholeFolderKept',
                      'Whole folder kept'
                    )}
                  </span>
                ) : (
                  <span className="text-2xs text-muted-foreground">
                    {t(
                      'components.settings.workspaceCleanup.folderCluster.deleteTogether',
                      'All members delete together'
                    )}
                  </span>
                )}
              </div>
              {entry.rows.map((row, index) => (
                <ConfirmWorkspaceRow
                  key={workspaceCleanupRowKey(row)}
                  row={row}
                  pinned={kept.has(workspaceCleanupRowKey(row))}
                  held={isHeld(row)}
                  confirming={confirming}
                  onToggleKeep={() => onToggleKeep(row)}
                  className={index > 0 ? 'border-t border-border/50' : undefined}
                />
              ))}
            </div>
          )
        }
        const { row } = entry
        return (
          <div
            key={workspaceCleanupRowKey(row)}
            role="listitem"
            className="rounded-lg border border-border/70 bg-card/40"
          >
            <ConfirmWorkspaceRow
              row={row}
              pinned={kept.has(workspaceCleanupRowKey(row))}
              held={isHeld(row)}
              confirming={confirming}
              onToggleKeep={() => onToggleKeep(row)}
            />
          </div>
        )
      })}
    </div>
  )
}
