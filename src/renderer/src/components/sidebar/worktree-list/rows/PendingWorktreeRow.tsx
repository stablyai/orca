import React from 'react'
import { AlertTriangle, Loader2, X } from 'lucide-react'
import { appStoreActions } from '@/store/actions'
import { useStartPageFocused } from '../../use-start-page-focused'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import {
  getCreationProgressLabel,
  pendingCreationTitle,
  type PendingWorktreeCreation
} from '@/lib/workspace/creation/pending-worktree-creation'
import { worktreeCreateTimeoutShortLabel } from '@/lib/workspace/creation/worktree-create-timeout'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

function statusLabel(entry: PendingWorktreeCreation, t: Translate = translate): string {
  if (entry.status === 'error') {
    if (entry.timeout) {
      return worktreeCreateTimeoutShortLabel(entry.timeout, t)
    }
    return (
      entry.error ??
      t('auto.components.sidebar.PendingWorktreeRow.creationFailed', 'Creation failed')
    )
  }
  return getCreationProgressLabel(entry, t)
}

/** Host-owned creation with no request in this window, such as a phone or CLI creation. */
function HostCreationRow({ repoName }: { repoName: string | null }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex w-full items-center gap-2 rounded-md border border-transparent px-2 py-1.5">
      <span className="flex size-4 shrink-0 items-center justify-center">
        <Loader2 className="size-4 animate-spin text-muted-foreground" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-sidebar-foreground">
          {t('auto.components.sidebar.PendingWorktreeRow.creatingWorkspace', 'Creating workspace…')}
        </span>
        <span className="block truncate text-[11px] text-muted-foreground">{repoName}</span>
      </span>
    </div>
  )
}

export function PendingWorktreeRow({
  creationId,
  repoName
}: {
  creationId: string
  repoName: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const entry = useAppStoreEntry('pendingWorktreeCreations', creationId)
  const startPageFocused = useStartPageFocused()
  const active = useAppStoreKey(
    'activePendingCreationId',
    (activePendingCreationId) => activePendingCreationId === creationId
  )
  if (!entry) {
    return <HostCreationRow repoName={repoName} />
  }

  const isError = entry.status === 'error'
  return (
    <div
      className={cn(
        'group flex w-full items-center gap-1 rounded-md transition-colors',
        active && !startPageFocused
          ? 'border border-sidebar-ring/35 bg-sidebar-accent/70 ring-1 ring-sidebar-ring/30'
          : 'border border-transparent hover:bg-sidebar-accent/60'
      )}
    >
      <button
        type="button"
        // No real worktree exists yet; pending-creation activation owns the content loader.
        onClick={() => {
          appStoreActions.leaveStartPage()
          appStoreActions.setActivePendingWorktreeCreation(creationId)
          appStoreActions.updatePendingWorktreeCreation(creationId, { loaderVisible: true })
          appStoreActions.setActiveView('terminal')
        }}
        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left"
      >
        <span className="flex size-4 shrink-0 items-center justify-center">
          {isError ? (
            <AlertTriangle className="size-3.5 text-destructive" />
          ) : (
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium text-sidebar-foreground">
            {pendingCreationTitle(entry, t)}
          </span>
          <span
            className={cn(
              'block truncate text-[11px] tabular-nums',
              isError ? 'text-destructive/90' : 'text-muted-foreground'
            )}
          >
            {statusLabel(entry, t)}
          </span>
        </span>
      </button>
      <button
        type="button"
        title={t('auto.components.sidebar.PendingWorktreeRow.188f6922a0', 'Cancel')}
        aria-label={t(
          'auto.components.sidebar.PendingWorktreeRow.af21e953d1',
          'Cancel worktree creation'
        )}
        onClick={() => appStoreActions.removePendingWorktreeCreation(creationId)}
        className={cn(
          'mr-1 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-opacity hover:bg-sidebar-accent hover:text-foreground focus-visible:opacity-100',
          isError ? 'opacity-100' : 'can-hover:opacity-0 group-hover:opacity-100'
        )}
      >
        <X className="size-3.5" />
      </button>
    </div>
  )
}
