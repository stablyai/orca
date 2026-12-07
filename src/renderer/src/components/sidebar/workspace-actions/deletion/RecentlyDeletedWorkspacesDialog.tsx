import React, { useCallback, useState } from 'react'
import { Folder, GitBranch, Loader2, RotateCcw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import {
  resolveDeletedWorkspacesLimit,
  type DeletedWorkspaceEntry
} from '../../../../../../shared/workspace/deleted-workspaces'
import { useDeletedWorkspaces } from './use-deleted-workspaces'
import {
  emptyDeletedWorkspacesTrash,
  permanentlyDeleteTrashedWorkspace,
  restoreDeletedWorkspaces
} from './deleted-workspaces-actions'

function formatDeletedAge(deletedAt: number, now: number): string {
  const diffMs = Math.max(0, now - deletedAt)
  const minutes = Math.floor(diffMs / 60_000)
  if (minutes < 1) {
    return 'just now'
  }
  if (minutes < 60) {
    return `${minutes}m ago`
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return `${hours}h ago`
  }
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

const RecentlyDeletedWorkspacesDialog = React.memo(function RecentlyDeletedWorkspacesDialog() {
  const t = useTranslate()
  useUiLanguageRevision()
  const activeModal = useAppStore((s) => s.activeModal)
  const closeModal = useAppStore((s) => s.closeModal)
  const retentionLimit = useAppStore((s) =>
    resolveDeletedWorkspacesLimit(s.settings?.deletedWorkspacesLimit)
  )
  const entries = useDeletedWorkspaces()
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [confirmEmpty, setConfirmEmpty] = useState(false)
  const [emptying, setEmptying] = useState(false)
  const isOpen = activeModal === 'recently-deleted-workspaces'
  const now = Date.now()

  const entryKey = (entry: DeletedWorkspaceEntry): string =>
    `${entry.hostId ?? 'local'}|${entry.id}`

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) {
        setConfirmEmpty(false)
        closeModal()
      }
    },
    [closeModal]
  )

  const handleRestore = useCallback(
    async (entry: DeletedWorkspaceEntry) => {
      const key = entryKey(entry)
      setConfirmEmpty(false)
      setBusyKey(key)
      try {
        const ref =
          entry.kind === 'folder'
            ? {
                kind: 'folder' as const,
                id: entry.id,
                folderWorkspaceId: entry.folderWorkspaceId,
                ...(entry.hostId ? { hostId: entry.hostId } : {}),
                displayName: entry.displayName
              }
            : {
                kind: 'worktree' as const,
                id: entry.id,
                ...(entry.hostId ? { hostId: entry.hostId } : {}),
                displayName: entry.displayName
              }
        const restored = await restoreDeletedWorkspaces([ref], { openFirst: true })
        if (restored) {
          closeModal()
        }
      } finally {
        setBusyKey((current) => (current === key ? null : current))
      }
    },
    [closeModal]
  )

  const handlePermanentDelete = useCallback(async (entry: DeletedWorkspaceEntry) => {
    const key = entryKey(entry)
    setConfirmEmpty(false)
    setBusyKey(key)
    try {
      await permanentlyDeleteTrashedWorkspace(entry)
    } finally {
      setBusyKey((current) => (current === key ? null : current))
    }
  }, [])

  const handleEmptyTrash = useCallback(async () => {
    if (!confirmEmpty) {
      setConfirmEmpty(true)
      return
    }
    setEmptying(true)
    try {
      await emptyDeletedWorkspacesTrash()
      setConfirmEmpty(false)
    } finally {
      setEmptying(false)
    }
  }, [confirmEmpty])

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[75vh] max-w-lg flex-col gap-4">
        <DialogHeader>
          <div className="flex items-center justify-between gap-2 pr-6">
            <DialogTitle>
              {t(
                'auto.components.sidebar.deletedWorkspaces.dialogTitle',
                'Recently Deleted Workspaces'
              )}
            </DialogTitle>
            <span className="rounded-full border border-border bg-muted/50 px-2 py-0.5 font-mono text-2xs text-muted-foreground">
              {entries.length} / {retentionLimit}
            </span>
          </div>
          <DialogDescription>
            {t(
              'auto.components.sidebar.deletedWorkspaces.dialogDescription',
              'Up to {{limit}} recently deleted workspaces are kept here with their files, tabs, and chats. Deleting more permanently removes the oldest.',
              { limit: retentionLimit }
            )}
          </DialogDescription>
        </DialogHeader>

        {entries.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-md border border-dashed border-border py-10 text-center">
            <Trash2 className="size-5 text-muted-foreground/70" />
            <p className="text-sm text-muted-foreground">
              {t(
                'auto.components.sidebar.deletedWorkspaces.emptyState',
                'No recently deleted workspaces'
              )}
            </p>
          </div>
        ) : (
          <div className="scrollbar-sleek -mx-1 flex-1 overflow-y-auto px-1">
            <ul className="divide-y divide-border rounded-md border border-border">
              {entries.map((entry) => {
                const key = entryKey(entry)
                const isRowBusy = busyKey === key || emptying
                const shortBranch = !entry.isFolder
                  ? entry.branch.replace(/^refs\/heads\//, '')
                  : ''
                const metaParts = [
                  entry.projectName,
                  shortBranch && shortBranch !== entry.displayName ? shortBranch : '',
                  formatDeletedAge(entry.deletedAt, now)
                ].filter(Boolean)

                return (
                  <li
                    key={key}
                    className="flex items-center justify-between gap-3 px-3 py-2.5 transition-colors hover:bg-accent/50"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      {entry.isFolder ? (
                        <Folder className="size-4 shrink-0 text-muted-foreground" />
                      ) : (
                        <GitBranch className="size-4 shrink-0 text-muted-foreground" />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-foreground">
                          {entry.displayName}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {metaParts.join(' · ')}
                        </p>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={isRowBusy}
                        onClick={() => void handleRestore(entry)}
                      >
                        {busyKey === key ? (
                          <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
                        ) : (
                          <RotateCcw className="size-3.5" />
                        )}
                        {t('auto.components.sidebar.deletedWorkspaces.restore', 'Restore')}
                      </Button>

                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            disabled={isRowBusy}
                            aria-label={t(
                              'auto.components.sidebar.deletedWorkspaces.deletePermanently',
                              'Delete permanently'
                            )}
                            className="text-muted-foreground hover:text-destructive"
                            onClick={() => void handlePermanentDelete(entry)}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="top" sideOffset={4}>
                          {t(
                            'auto.components.sidebar.deletedWorkspaces.deletePermanently',
                            'Delete permanently'
                          )}
                        </TooltipContent>
                      </Tooltip>
                    </div>
                  </li>
                )
              })}
            </ul>
          </div>
        )}

        <DialogFooter className="flex items-center justify-between sm:justify-between">
          <div className="flex items-center gap-2">
            {entries.length > 0 ? (
              <>
                <Button
                  type="button"
                  variant={confirmEmpty ? 'destructive' : 'ghost'}
                  size="sm"
                  disabled={emptying || busyKey !== null}
                  className={
                    confirmEmpty ? undefined : 'text-muted-foreground hover:text-destructive'
                  }
                  onClick={() => void handleEmptyTrash()}
                >
                  {emptying ? (
                    <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
                  ) : null}
                  {confirmEmpty
                    ? t(
                        'auto.components.sidebar.deletedWorkspaces.confirmEmpty',
                        'Confirm permanent delete ({{count}})',
                        { count: entries.length }
                      )
                    : t('auto.components.sidebar.deletedWorkspaces.emptyTrash', 'Empty Trash')}
                </Button>
                {confirmEmpty ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={emptying}
                    onClick={() => setConfirmEmpty(false)}
                  >
                    {t('auto.components.sidebar.deletedWorkspaces.cancelEmpty', 'Cancel')}
                  </Button>
                ) : null}
              </>
            ) : null}
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={() => handleOpenChange(false)}>
            {t('auto.components.sidebar.deletedWorkspaces.close', 'Close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
})

export default RecentlyDeletedWorkspacesDialog
