// @protected-copy
import { DialogDisclosure, DialogError } from '@/components/ui/dialog-parts'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  classifyWorktreeForceDeleteReason,
  type WorktreeForceDeleteReason
} from '../../../../../../shared/worktree/removal/removal'

function getForceDeleteSummary(
  reason: WorktreeForceDeleteReason | null,
  t: Translate
): string | null {
  if (!reason) {
    return null
  }
  switch (reason) {
    case 'dirty':
      return t(
        'worktree.delete.forceExplanation',
        "Git couldn't delete it because it has uncommitted changes."
      )
    case 'running-agent-session':
      return t(
        'worktree.delete.forceReason.runningAgentSession',
        "Couldn't delete because an agent session is still running."
      )
    case 'unstopped-pty':
      return t(
        'worktree.delete.forceReason.unstoppedPty',
        "Couldn't delete because a terminal process is still running."
      )
    case 'submodules':
      return t(
        'worktree.delete.forceReason.submodules',
        "Git couldn't delete it because it contains submodules."
      )
    case 'orphan-directory':
      return t(
        'worktree.delete.forceReason.orphanDirectory',
        'Workspace folder remains on disk without Git registration.'
      )
    case 'missing-registration':
      return t(
        'worktree.delete.forceReason.missingRegistration',
        'Worktree is no longer registered with Git.'
      )
  }
}

export function DeleteWorktreeError({
  message,
  canForceDelete,
  forceDeleteReason
}: {
  message: string
  canForceDelete: boolean
  forceDeleteReason?: WorktreeForceDeleteReason | null
}): React.JSX.Element {
  const t = useTranslate()
  const resolvedReason = canForceDelete
    ? (forceDeleteReason ?? classifyWorktreeForceDeleteReason(message))
    : null
  const reasonSummary = getForceDeleteSummary(resolvedReason, t)
  const firstLine = message.split('\n')[0]?.trim() || message
  const summary = reasonSummary ?? firstLine
  const needsDetails =
    canForceDelete || message.includes('\n') || message.length > 90 || summary !== message

  return (
    <div className="min-w-0 space-y-1.5">
      <DialogError title={summary}>
        <span className="block min-w-0 truncate">{summary}</span>
      </DialogError>
      {needsDetails ? (
        <DialogDisclosure
          label={t('worktree.delete.showDetails', 'Show details')}
          variant="code"
          status="muted"
        >
          <p className="whitespace-pre-wrap break-all">{message}</p>
        </DialogDisclosure>
      ) : null}
    </div>
  )
}
