import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Loader2, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import {
  resolveDeletedWorkspacesLimit,
  type DeletedWorkspaceEntry
} from '../../../../../../shared/workspace/deleted-workspaces'
import { useDeletedWorkspaces } from './use-deleted-workspaces'
import { RecentlyDeletedWorkspaceRow } from './RecentlyDeletedWorkspaceRow'
import {
  emptyDeletedWorkspacesTrash,
  permanentlyDeleteTrashedWorkspace,
  restoreDeletedWorkspaces
} from './deleted-workspaces-actions'

const entryKey = (entry: DeletedWorkspaceEntry): string => `${entry.hostId ?? 'local'}|${entry.id}`

const RecentlyDeletedWorkspacesDialog = React.memo(function RecentlyDeletedWorkspacesDialog() {
  const t = useTranslate()
  useUiLanguageRevision()
  const activeModal = useAppStore((s) => s.activeModal)
  const closeModal = useAppStore((s) => s.closeModal)
  const retentionLimit = useAppStore((s) =>
    resolveDeletedWorkspacesLimit(s.settings?.deletedWorkspacesLimit)
  )
  const entries = useDeletedWorkspaces()
  const [pendingActions, setPendingActions] = useState<ReadonlyMap<string, 'restore' | 'delete'>>(
    () => new Map()
  )
  const [confirmEmpty, setConfirmEmpty] = useState(false)
  const [emptying, setEmptying] = useState(false)
  const isOpen = activeModal === 'recently-deleted-workspaces'
  const openSessionIdRef = useRef(0)
  const restoredWorkspaceRef = useRef(false)
  const openerRef = useRef<HTMLElement | null>(null)
  const now = Date.now()

  useLayoutEffect(() => {
    if (!isOpen) {
      return
    }
    openSessionIdRef.current += 1
    const active = document.activeElement
    if (active instanceof HTMLElement && !active.closest('[role="dialog"]')) {
      openerRef.current = active
    }
  }, [isOpen])

  const setPendingAction = useCallback((key: string, action: 'restore' | 'delete' | null) => {
    setPendingActions((prev) => {
      const next = new Map(prev)
      if (action) {
        next.set(key, action)
      } else {
        next.delete(key)
      }
      return next
    })
  }, [])

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) {
        setConfirmEmpty(false)
        if (useAppStore.getState().activeModal === 'recently-deleted-workspaces') {
          closeModal()
        }
      }
    },
    [closeModal]
  )

  const handleCloseAutoFocus = useCallback((event: Event) => {
    if (restoredWorkspaceRef.current) {
      restoredWorkspaceRef.current = false
      return
    }
    event.preventDefault()
    const opener = openerRef.current
    openerRef.current = null
    if (opener && opener.isConnected && !opener.matches(':disabled')) {
      opener.focus()
      return
    }
    const fallback =
      document.querySelector<HTMLElement>('[data-testid="sidebar-recently-deleted-trigger"]') ??
      document.querySelector<HTMLElement>('aside button:not(:disabled), [tabindex="0"]')
    fallback?.focus()
  }, [])

  const handleRestore = useCallback(
    async (entry: DeletedWorkspaceEntry) => {
      const key = entryKey(entry)
      const restoreSessionId = openSessionIdRef.current
      setConfirmEmpty(false)
      setPendingAction(key, 'restore')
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
        if (
          restored &&
          openSessionIdRef.current === restoreSessionId &&
          useAppStore.getState().activeModal === 'recently-deleted-workspaces'
        ) {
          restoredWorkspaceRef.current = true
          closeModal()
        }
      } finally {
        setPendingAction(key, null)
      }
    },
    [closeModal, setPendingAction]
  )

  const handlePermanentDelete = useCallback(
    async (entry: DeletedWorkspaceEntry) => {
      const key = entryKey(entry)
      setConfirmEmpty(false)
      setPendingAction(key, 'delete')
      try {
        await permanentlyDeleteTrashedWorkspace(entry)
      } finally {
        setPendingAction(key, null)
      }
    },
    [setPendingAction]
  )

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
      <DialogContent
        className="flex max-h-[75vh] max-w-lg flex-col gap-4"
        onCloseAutoFocus={handleCloseAutoFocus}
      >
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
                return (
                  <RecentlyDeletedWorkspaceRow
                    key={key}
                    entry={entry}
                    now={now}
                    pendingAction={pendingActions.get(key)}
                    emptying={emptying}
                    onRestore={(target) => void handleRestore(target)}
                    onPermanentDelete={(target) => void handlePermanentDelete(target)}
                  />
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
                  disabled={emptying || pendingActions.size > 0}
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
