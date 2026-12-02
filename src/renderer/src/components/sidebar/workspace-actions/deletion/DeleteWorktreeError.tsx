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
        'Contains submodules. Force delete permanently removes their unpushed commits, branches, and stashes.'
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

function getConciseErrorLine(message: string): string {
  const firstLine = message.split('\n')[0]?.trim() || message
  return firstLine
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
    ? (classifyWorktreeForceDeleteReason(message) ?? forceDeleteReason ?? null)
    : null
  const reasonSummary = getForceDeleteSummary(resolvedReason, t)
  const summary = reasonSummary ?? getConciseErrorLine(message)
  const showDetails =
    canForceDelete || summary !== message || message.includes('\n') || message.length > 64

  const wrapAlert = resolvedReason === 'submodules'

  return (
    <div className="min-w-0 space-y-1.5 pb-2">
      <DialogError title={summary}>
        <span className={wrapAlert ? 'block min-w-0 break-words' : 'block min-w-0 truncate'}>
          {summary}
        </span>
      </DialogError>
      {showDetails ? (
        <DialogDisclosure
          label={t('worktree.delete.showDetails', 'Show details')}
          variant="code"
          status="muted"
        >
          <p className="whitespace-pre-wrap break-words">{message}</p>
        </DialogDisclosure>
      ) : null}
    </div>
  )
}
