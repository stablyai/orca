import React from 'react'
import { Loader2 } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  getKnownWorkspaceCleanupActivityAt,
  type WorkspaceCleanupCandidate
} from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import type { WorkspaceCleanupFailure } from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { getWorkspaceCleanupCandidateHostId } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { WorkspaceCleanupRetryButton } from '../removal/workspace-cleanup-retry-button'
import type {
  WorkspaceCleanupPickRow,
  WorkspaceCleanupPreset
} from '../browse/workspace-cleanup-presets'
import {
  getWorkspaceCleanupCandidateAccessibleName,
  getWorkspaceCleanupCandidateHostLabel
} from './workspace-cleanup-host-label'
import { formatWorkspaceCleanupRelativeTime } from './workspace-cleanup-relative-time'
import { getWorkspaceCleanupRowNotice } from './workspace-cleanup-row-notice'
import { getWorkspaceCleanupBlockerLabel } from './workspace-cleanup-candidate-labels'

export type WorkspaceCleanupDeletionPhase = 'deleting' | 'queued'

const TAG_TONE: Partial<Record<WorkspaceCleanupPreset, string>> = {
  changed: 'text-status-warning-text',
  merged: 'text-status-success'
}

// Memoized: a keystroke or a tick re-renders only the rows whose props changed.
export const CandidateRow = React.memo(function CandidateRow({
  row: { candidate, identity, reason, locked },
  now,
  deletionPhase,
  failure,
  selected,
  onToggleSelected,
  onDeleteAnyway
}: {
  row: WorkspaceCleanupPickRow
  now: number
  deletionPhase?: WorkspaceCleanupDeletionPhase
  failure?: WorkspaceCleanupFailure
  selected: boolean
  onToggleSelected: (identity: string) => void
  onDeleteAnyway: (candidate: WorkspaceCleanupCandidate) => void
}): React.JSX.Element {
  const t = useTranslate()
  const dirtyFiles = candidate.git.dirtyFileCount ?? 0
  // Why: an ignored row has no restore control here, so the tag is the only sign it was set aside.
  const ignored = candidate.blockers.includes('dismissed') && reason !== 'changed'
  const tag = locked
    ? candidate.blockers.includes('wsl-stopped')
      ? candidate.git.stoppedWslDistro
        ? t('components.settings.workspaceCleanup.keep.wslStopped', "WSL distro isn't running")
        : getWorkspaceCleanupBlockerLabel('wsl-stopped')
      : getWorkspaceCleanupBlockerLabel('locked-by-git')
    : deletionPhase
      ? deletionPhase === 'queued'
        ? t(
            'auto.components.workspace.cleanup.workspace.cleanup.candidate.row.e1135728e3',
            'Queued for deletion'
          )
        : t(
            'auto.components.workspace.cleanup.workspace.cleanup.candidate.row.b5d2b33e47',
            'Deleting…'
          )
      : ignored
        ? t('auto.components.workspace.cleanup.candidateRow.dismissedBlocker', 'Ignored')
        : reason === 'changed'
          ? dirtyFiles > 0
            ? t('components.workspace.cleanup.row.unsavedFiles', '{{count}} unsaved files', {
                count: dirtyFiles,
                defaultValue_one: '{{count}} unsaved file'
              })
            : (getWorkspaceCleanupRowNotice(candidate, 'local-files', t)?.text ??
              // Why: a changed row always carries a tag, even when evidence names no specific kind.
              t('components.workspace.cleanup.browse.presetChanged', 'Has changes'))
          : reason === 'merged'
            ? t('components.workspace.cleanup.row.prMerged', 'PR merged')
            : reason === 'idle'
              ? t('components.workspace.cleanup.row.idle', 'Idle')
              : reason === 'clean'
                ? t('components.workspace.cleanup.row.noChanges', 'No changes')
                : null
  return (
    <div className="px-2">
      <label
        className={cn(
          'flex h-10 cursor-pointer items-center gap-2.5 rounded-md px-2 hover:bg-accent/60',
          selected && 'bg-accent/40',
          (deletionPhase || locked) && 'cursor-default opacity-70',
          locked && 'hover:bg-transparent'
        )}
      >
        {locked ? (
          // Never selectable; the spacer keeps names aligned with checkbox rows.
          <span aria-hidden className="size-4 shrink-0" />
        ) : deletionPhase ? (
          <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
        ) : (
          <Checkbox
            checked={selected}
            aria-label={t(
              'auto.components.workspace.cleanup.WorkspaceCleanupDialog.bbb1ab6a6f',
              'Select {{value0}}',
              { value0: getWorkspaceCleanupCandidateAccessibleName(candidate, t) }
            )}
            onCheckedChange={() => onToggleSelected(identity)}
          />
        )}
        <span className="min-w-0 flex-1 truncate text-[13px]" title={candidate.displayName}>
          {candidate.displayName}
          <span className="ml-1.5 text-xs text-muted-foreground">
            {getWorkspaceCleanupCandidateHostId(candidate) === LOCAL_EXECUTION_HOST_ID
              ? candidate.repoName
              : t('components.workspace.cleanup.row.projectOnHost', '{{project}} · {{host}}', {
                  project: candidate.repoName,
                  host: getWorkspaceCleanupCandidateHostLabel(candidate, t)
                })}
          </span>
        </span>
        {tag ? (
          <span
            title={tag}
            className={cn(
              'max-w-[45%] shrink-0 truncate rounded-sm bg-muted px-1.5 py-px text-2xs text-muted-foreground',
              !deletionPhase && !ignored && reason && TAG_TONE[reason]
            )}
          >
            {tag}
          </span>
        ) : null}
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {formatWorkspaceCleanupRelativeTime(
            getKnownWorkspaceCleanupActivityAt(candidate),
            now,
            t
          )}
        </span>
      </label>
      {locked ? (
        <div className="px-2 pb-1 pl-8.5 text-xs text-muted-foreground">
          {getWorkspaceCleanupRowNotice(candidate, 'cannot-delete', t)?.text}
        </div>
      ) : failure ? (
        <div className="flex min-h-5 items-center gap-1.5 px-2 pb-1 pl-8.5 text-xs text-destructive">
          <span className="min-w-0 break-words">{failure.message}</span>
          {failure.canDeleteAnyway ? (
            <WorkspaceCleanupRetryButton candidate={candidate} onConfirm={onDeleteAnyway} />
          ) : null}
        </div>
      ) : null}
    </div>
  )
})
