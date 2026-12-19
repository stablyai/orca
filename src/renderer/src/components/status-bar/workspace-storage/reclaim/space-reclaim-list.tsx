import { AlertTriangle, FolderX, GitBranch, HardDrive, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { formatBytes } from '../../../../../../shared/text/format-bytes'
import type {
  SpaceReclaimCandidate,
  SpaceReclaimGroup
} from '../../../../../../shared/workspace-disk-space/space-reclaim-types'
import {
  SPACE_RECLAIM_GROUP_ORDER,
  spaceReclaimCandidateName,
  spaceReclaimGroupTitle,
  spaceReclaimReasonText
} from '../../../../../../shared/workspace-disk-space/space-reclaim-labels'

const GROUP_ICON: Record<SpaceReclaimGroup, typeof HardDrive> = {
  'idle-worktree': GitBranch,
  'orca-cache': HardDrive,
  'unmanaged-worktree': GitBranch,
  'stray-folder': FolderX,
  'kept-work': AlertTriangle,
  'big-folder': HardDrive
}

function groupSize(candidates: readonly SpaceReclaimCandidate[]): number {
  return candidates.reduce((sum, candidate) => sum + (candidate.sizeBytes ?? 0), 0)
}

function CandidateRow({
  candidate,
  busy,
  onAction
}: {
  candidate: SpaceReclaimCandidate
  busy: boolean
  onAction: (candidate: SpaceReclaimCandidate) => void
}): React.JSX.Element {
  const t = useTranslate()
  const name = spaceReclaimCandidateName(candidate, t)
  const actionLabel =
    candidate.action === 'clear-cache'
      ? t('workspaceSpace.reclaim.action.clear', 'Clear')
      : candidate.action === 'remove-worktree'
        ? t('workspaceSpace.reclaim.action.removeWorktree', 'Remove worktree')
        : t('workspaceSpace.reclaim.action.remove', 'Remove')
  return (
    <li className="flex items-center gap-3 py-1.5" data-space-reclaim-candidate={candidate.id}>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-2 text-sm">
          <span className="truncate font-medium text-foreground" title={candidate.path}>
            {name}
          </span>
          {candidate.branch ? (
            <span className="truncate text-xs text-muted-foreground">{candidate.branch}</span>
          ) : null}
        </div>
        <div className="truncate text-xs text-muted-foreground" title={candidate.path}>
          {[candidate.repoDisplayName, spaceReclaimReasonText(candidate, t)]
            .filter(Boolean)
            .join(' · ')}
        </div>
      </div>
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
        {candidate.sizeBytes === null ? '—' : formatBytes(candidate.sizeBytes)}
      </span>
      {candidate.action ? (
        <Button
          variant="ghost"
          size="xs"
          disabled={busy}
          onClick={() => onAction(candidate)}
          aria-label={`${actionLabel}: ${name}`}
        >
          <Trash2 />
          {actionLabel}
        </Button>
      ) : null}
    </li>
  )
}

/** Reclaim candidates grouped by why they are listed, biggest groups' items first. */
export function SpaceReclaimList({
  candidates,
  busyIds,
  onAction
}: {
  candidates: readonly SpaceReclaimCandidate[]
  busyIds: ReadonlySet<string>
  onAction: (candidate: SpaceReclaimCandidate) => void
}): React.JSX.Element {
  const t = useTranslate()
  if (candidates.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        {t('workspaceSpace.reclaim.empty', 'Nothing to free up here right now.')}
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-4">
      {SPACE_RECLAIM_GROUP_ORDER.map((group) => {
        const rows = candidates.filter((candidate) => candidate.group === group)
        if (rows.length === 0) {
          return null
        }
        const Icon = GROUP_ICON[group]
        return (
          <section key={group} aria-label={spaceReclaimGroupTitle(group, t)}>
            <h3 className="flex items-center gap-1.5 border-b border-border pb-1 text-xs font-medium text-foreground">
              <Icon className="size-3.5 text-muted-foreground" aria-hidden />
              <span className="flex-1">{spaceReclaimGroupTitle(group, t)}</span>
              <span className="tabular-nums text-muted-foreground">
                {formatBytes(groupSize(rows))}
              </span>
            </h3>
            <ul className="divide-y divide-border/60">
              {rows.map((candidate) => (
                <CandidateRow
                  key={candidate.id}
                  candidate={candidate}
                  busy={busyIds.has(candidate.id)}
                  onAction={onAction}
                />
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
