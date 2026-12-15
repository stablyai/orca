import React from 'react'
import { Loader2 } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { WorkspaceCleanupCandidate } from '../../../../../shared/workspace-cleanup/workspace-cleanup'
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

export type WorkspaceCleanupDeletionPhase = 'deleting' | 'queued'

const TAG_TONE: Partial<Record<WorkspaceCleanupPreset, string>> = {
  changed: 'text-status-warning-text',
  merged: 'text-status-success'
}

// Memoized: a keystroke or a tick re-renders only the rows whose props changed.
export const CandidateRow = React.memo(function CandidateRow({
  row: { candidate, identity, reason },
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
  const tag = deletionPhase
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
          deletionPhase && 'cursor-default opacity-70'
        )}
      >
<<<<<<< HEAD
        <div className="flex h-6 items-center">
          {selectable ? (
            <Checkbox
              checked={selected}
              aria-label={t(
                'auto.components.workspace.cleanup.WorkspaceCleanupDialog.bbb1ab6a6f',
                'Select {{value0}}',
                { value0: candidateAccessibleName }
              )}
              onCheckedChange={() => onToggleSelected(identity)}
            />
          ) : deleting ? (
            <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" />
          ) : !queueable ? (
            <span
              role="img"
              aria-label={lockReason ?? undefined}
              className="flex size-4 shrink-0 items-center justify-center"
            >
              <Lock className="size-3.5 text-muted-foreground/70" aria-hidden="true" />
            </span>
          ) : (
            <div className="size-4 shrink-0" aria-hidden="true" />
          )}
        </div>

        <div className="min-w-0">
          <div className="flex h-6 min-w-0 items-center gap-2">
            <span data-workspace-cleanup-row-name className="min-w-0 truncate text-sm font-medium">
              {candidate.displayName}
            </span>
            <span
              className="inline-flex min-w-0 max-w-64 shrink-[4] items-center gap-1 text-xs text-muted-foreground"
              aria-label={t(
                'components.workspace.cleanup.browse.projectNamed',
                'Project: {{value0}}',
                { value0: candidate.repoName }
              )}
            >
              <RepoIconGlyph
                repoIcon={repo?.repoIcon}
                color={resolveRepoHeaderColor(repo?.badgeColor)}
                className="size-3 shrink-0"
                iconClassName="size-3"
              />
              <span className="truncate">
                {!isLocalHost
                  ? t('components.workspace.cleanup.row.projectOnHost', '{{project}} · {{host}}', {
                      project: candidate.repoName,
                      host: hostLabel
                    })
                  : candidate.repoName}
              </span>
            </span>
          </div>

          {deleting || notice || ignored ? (
            // One fixed-height line that never wraps: a long notice truncates (full text in its
            // title) so late or live data cannot grow the row past two lines.
            <div className="mt-0.5 flex h-5 min-w-0 flex-nowrap items-center gap-x-1.5 overflow-hidden text-xs">
              {deleting ? (
                <span className="truncate text-muted-foreground">
                  {deletionPhase === 'queued'
                    ? t(
                        'auto.components.workspace.cleanup.workspace.cleanup.candidate.row.e1135728e3',
                        'Queued for deletion'
                      )
                    : t(
                        'auto.components.workspace.cleanup.workspace.cleanup.candidate.row.b5d2b33e47',
                        'Deleting…'
                      )}
                </span>
              ) : notice ? (
                <span
                  title={notice.text}
                  className={cn(
                    'min-w-0 truncate',
                    notice.tone === 'warning' ? 'text-status-warning-text' : 'text-muted-foreground'
                  )}
                >
                  {notice.text}
                </span>
              ) : null}
              {canForget && group === 'cannot-delete' ? (
                <Button variant="link" size="inline" onClick={() => onForgetLocally(candidate)}>
                  <span className="text-xs">
                    {t(
                      'auto.components.sidebar.ForgetSshWorkspaceDialog.forget',
                      'Remove from Topo'
                    )}
                  </span>
                </Button>
              ) : null}
              {ignored && !deleting ? (
                <span className="shrink-0 text-muted-foreground">
                  {t(
                    'auto.components.workspace.cleanup.WorkspaceCleanupDialog.e8b3741ff7',
                    'Ignored'
                  )}
                </span>
              ) : null}
            </div>
          ) : null}

          {failure ? (
            <div className="mt-1 flex min-h-5 items-center gap-1.5 text-xs text-destructive">
              <span>{failure.message}</span>
              {failure.canDeleteAnyway && onDeleteAnyway ? (
                <WorkspaceCleanupRetryButton candidate={candidate} onConfirm={onDeleteAnyway} />
              ) : null}
            </div>
=======
        {deletionPhase ? (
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
          {formatWorkspaceCleanupRelativeTime(candidate.lastActivityAt, now, t)}
        </span>
      </label>
      {failure ? (
        <div className="flex min-h-5 items-center gap-1.5 px-2 pb-1 pl-8.5 text-xs text-destructive">
          <span>{failure.message}</span>
          {failure.canDeleteAnyway ? (
            <WorkspaceCleanupRetryButton candidate={candidate} onConfirm={onDeleteAnyway} />
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
          ) : null}
        </div>
      ) : null}
    </div>
  )
})
