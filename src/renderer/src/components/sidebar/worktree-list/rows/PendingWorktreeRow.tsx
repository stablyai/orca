import React from 'react'
import { AlertTriangle, X } from 'lucide-react'
import { appStoreActions } from '@/store/actions'
import { useStartPageFocused } from '../../use-start-page-focused'
import { selectDrawsWorktreeCardV2 } from '@/store/appearance/worktree-card-style'
import { useAppStoreEntry, useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { TextSweep } from '@/components/ui/text-sweep'
import { cn } from '@/lib/class-names'
import {
  hasPendingCreationName,
  pendingCreationTitle,
  type PendingWorktreeCreation
} from '@/lib/workspace/creation/pending-worktree-creation'
import { getCreationProgressLabel } from '@/lib/workspace/creation/creation-progress-detail-label'
import { useTranslate } from '@/i18n/use-translate'

type PendingRowLayout = 'cards' | 'threads'

// Each list's own title column, so the name stays put when the finished row replaces this one.
const LAYOUT_CLASS_NAMES: Record<PendingRowLayout, string> = {
  cards: 'pl-8',
  threads: 'pl-2.25'
}

const TITLE_CLASS_NAME = 'block truncate text-[13px] leading-5'
const DETAIL_CLASS_NAME = 'block truncate text-[11px] leading-4 tabular-nums'

/** Host-owned creation with no request in this window, such as a phone or CLI creation. */
function HostCreationRow({
  repoName,
  layout
}: {
  repoName: string | null
  layout: PendingRowLayout
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      className={cn(
        'w-full rounded-lg border border-transparent py-1.5 pr-2',
        LAYOUT_CLASS_NAMES[layout]
      )}
    >
      <span className={TITLE_CLASS_NAME}>
        <TextSweep
          text={t(
            'auto.components.sidebar.PendingWorktreeRow.creatingWorkspace',
            'Creating workspace…'
          )}
        />
      </span>
      {repoName ? (
        <span className={cn(DETAIL_CLASS_NAME, 'text-muted-foreground')}>{repoName}</span>
      ) : null}
    </div>
  )
}

function CreationLines({ entry }: { entry: PendingWorktreeCreation }): React.JSX.Element {
  const t = useTranslate()
  const title = (
    <span className={cn(TITLE_CLASS_NAME, 'text-foreground')}>
      {pendingCreationTitle(entry, t)}
    </span>
  )
  if (entry.status === 'error') {
    return (
      <>
        {title}
        <span className="flex min-w-0 items-center gap-1 text-destructive">
          <AlertTriangle aria-hidden className="size-3 shrink-0" />
          <span className={DETAIL_CLASS_NAME}>
            {entry.error ??
              t('auto.components.sidebar.PendingWorktreeRow.creationFailed', 'Creation failed')}
          </span>
        </span>
      </>
    )
  }
  const progress = getCreationProgressLabel(entry, t)
  // Without a name yet, a "Creating new workspace" title would only repeat the progress line.
  return hasPendingCreationName(entry) ? (
    <>
      {title}
      <span className={DETAIL_CLASS_NAME}>
        <TextSweep text={progress} />
      </span>
    </>
  ) : (
    <span className={cn(TITLE_CLASS_NAME, 'tabular-nums')}>
      <TextSweep text={progress} />
    </span>
  )
}

export function PendingWorktreeRow({
  creationId,
  repoName,
  layout
}: {
  creationId: string
  repoName: string | null
  layout: PendingRowLayout
}): React.JSX.Element {
  const t = useTranslate()
  const entry = useAppStoreEntry('pendingWorktreeCreations', creationId)
  const startPageFocused = useStartPageFocused()
  const active = useAppStoreKey(
    'activePendingCreationId',
    (activePendingCreationId) => activePendingCreationId === creationId
  )
  const drawsV2Cards = useAppStoreFields(
    ['settings', 'worktreeCardsIntroChoice'],
    selectDrawsWorktreeCardV2
  )
  const v2Paint = layout === 'threads' || drawsV2Cards
  if (!entry) {
    return <HostCreationRow repoName={repoName} layout={layout} />
  }

  const isError = entry.status === 'error'
  const selected = active && !startPageFocused
  return (
    <div
      data-worktree-card-surface="true"
      data-worktree-card-v2={v2Paint ? '' : undefined}
      data-thread-row-card={layout === 'threads' ? '' : undefined}
      data-worktree-card-active={selected ? 'primary' : undefined}
      className={cn(
        'group flex w-full items-center rounded-lg border border-transparent',
        !selected && 'worktree-sidebar-card-hover'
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
        className={cn(
          'min-w-0 flex-1 cursor-pointer rounded-lg py-1.5 pr-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring',
          LAYOUT_CLASS_NAMES[layout]
        )}
      >
        <CreationLines entry={entry} />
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
          'mr-1 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-opacity hover:text-foreground focus-visible:opacity-100',
          isError ? 'opacity-100' : 'can-hover:opacity-0 group-hover:opacity-100'
        )}
      >
        <X className="size-3.5" />
      </button>
    </div>
  )
}
