import React from 'react'
import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { CopyButton } from '@/components/right-sidebar/checks-panel/comments/comment-controls'
import type { WorkspaceCleanupCandidate } from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import { formatGitStatus } from './workspace-cleanup-candidate-row-data'
import { getWorkspaceCleanupGitState } from '../query/workspace-cleanup-candidate-filter-sort'

type CandidateRowDetailsProps = {
  /** Non-git flags; git safety already reads in the Git line. */
  flags: string[]
  branchSafetyDetails: string[]
  candidate: WorkspaceCleanupCandidate
  contextDetails: string | null
  expanded: boolean
  /** False for rows whose git state is never read (main, folder, disconnected). */
  gitChecked: boolean
  lastActiveDetail: string
  /** Additional facts: review title, status, git signals. */
  extraFacts: readonly { label: string; value: string }[]
  onView: (candidate: WorkspaceCleanupCandidate) => void
  onForgetLocally?: (candidate: WorkspaceCleanupCandidate) => void
}

export function CandidateRowDetails({
  flags,
  branchSafetyDetails,
  candidate,
  contextDetails,
  expanded,
  gitChecked,
  lastActiveDetail,
  extraFacts,
  onView,
  onForgetLocally
}: CandidateRowDetailsProps): React.JSX.Element {
  const t = useTranslate()
  const gitDetail = gitChecked
    ? formatGitDetail(candidate, branchSafetyDetails[0], t)
    : candidate.blockers.includes('ssh-disconnected')
      ? t('components.workspace.cleanup.browse.gitNotCheckedOffline', 'Not checked (host offline)')
      : t('components.workspace.cleanup.browse.gitNotChecked', 'Not checked')

  return (
    <div
      className={cn(
        'grid overflow-hidden transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none',
        expanded
          ? 'grid-rows-[1fr] border-t border-border/50 bg-muted/35 opacity-100'
          : 'grid-rows-[0fr] opacity-0'
      )}
      aria-hidden={!expanded}
      data-workspace-cleanup-row-details
      inert={!expanded}
    >
      <div className="min-h-0 overflow-hidden">
        <div className="py-2.5 pr-4 pl-11">
          <dl className="grid select-text grid-cols-[6rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 text-xs">
            <DetailRow label={t('components.workspace.cleanup.browse.pathLabel', 'Path')} mono>
              <span className="flex min-w-0 items-center gap-1">
                <span className="truncate" title={candidate.path}>
                  {candidate.path}
                </span>
                <CopyButton
                  text={candidate.path}
                  title={t('components.workspace.cleanup.browse.copyPath', 'Copy path')}
                />
              </span>
            </DetailRow>
            {candidate.branch ? (
              <DetailRow
                label={t(
                  'auto.components.workspace.cleanup.WorkspaceCleanupDialog.bef0adef9b',
                  'Branch'
                )}
                mono
              >
                {candidate.branch}
              </DetailRow>
            ) : null}
            <DetailRow label={t('auto.components.workspace.cleanup.candidateRow.gitLabel', 'Git')}>
              {gitDetail}
            </DetailRow>
            <DetailRow label={t('components.workspace.cleanup.row.lastActiveLabel', 'Last active')}>
              {lastActiveDetail}
            </DetailRow>
            {extraFacts.map((fact) => (
              <DetailRow key={fact.label} label={fact.label}>
                {fact.value}
              </DetailRow>
            ))}
            {contextDetails ? (
              <DetailRow
                label={t('auto.components.workspace.cleanup.candidateRow.contextLabel', 'Context')}
              >
                {contextDetails}
              </DetailRow>
            ) : null}
            {flags.length > 0 ? (
              <DetailRow
                label={t('auto.components.workspace.cleanup.candidateRow.flagsLabel', 'Flags')}
                wrap
              >
                {flags.join(' · ')}
              </DetailRow>
            ) : null}
          </dl>
          <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-border/50 pt-2">
            <Button variant="outline" size="xs" onClick={() => onView(candidate)}>
              <ExternalLink className="size-3" />
              {t('components.workspace.cleanup.browse.openWorkspace', 'Open workspace')}
            </Button>
            {onForgetLocally ? (
              <Button variant="ghost-muted" size="xs" onClick={() => onForgetLocally(candidate)}>
                {t('auto.components.sidebar.ForgetSshWorkspaceDialog.forget', 'Remove from Orca')}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
}

function DetailRow({
  label,
  mono = false,
  wrap = false,
  children
}: {
  label: string
  mono?: boolean
  /** Wraps instead of truncating, for lists the row's "+N" promises to reveal in full. */
  wrap?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <>
      <dt className="font-medium text-foreground">{label}</dt>
      <dd
        className={cn(
          'm-0 min-w-0 text-muted-foreground',
          !wrap && 'truncate',
          mono && 'font-mono text-2xs'
        )}
      >
        {children}
      </dd>
    </>
  )
}

// "Unpushed commits" plus "Unpushed commits: 2" says the same thing twice; keep the count.
function formatGitDetail(
  candidate: WorkspaceCleanupCandidate,
  commits: string | undefined,
  t?: Translate
): string {
  if (!commits) {
    return formatGitStatus(candidate, t)
  }
  return getWorkspaceCleanupGitState(candidate) === 'unpushed'
    ? commits
    : `${formatGitStatus(candidate, t)} · ${commits}`
}
