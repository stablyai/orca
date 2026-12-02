// @protected-copy
import { DialogDisclosure, DialogError } from '@/components/ui/dialog-parts'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  classifyWorktreeForceDeleteReason,
  getLockedWorktreeRemovalReason,
  isLockedWorktreeRemovalError,
  isSubmoduleWorktreeRemovalRefusal,
  type WorktreeForceDeleteReason
} from '../../../../../../shared/worktree/removal/removal'

const DETACH_FAILED_EN_PREFIX = 'Could not detach all child workspaces. The parent was not deleted.'

function getForceDeleteSummary(
  reason: WorktreeForceDeleteReason | null,
  canForceDelete: boolean,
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
      return canForceDelete
        ? t(
            'worktree.delete.forceReason.submodules',
            'Contains submodules. Force delete permanently removes their unpushed commits, local branches, and stashes.'
          )
        : t('worktree.delete.reason.submodulesNoForce', 'This workspace has submodules.')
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

function stripDetachPrefix(message: string, t: Translate): string | null {
  const translatedPrefix = t(
    'worktree.delete.detachFailed',
    `${DETACH_FAILED_EN_PREFIX} {{error}}`,
    {
      error: ''
    }
  ).trim()
  for (const prefix of [translatedPrefix, DETACH_FAILED_EN_PREFIX]) {
    if (prefix && message.startsWith(prefix)) {
      const cause = message.slice(prefix.length).trim()
      return cause || null
    }
  }
  return null
}

function getLockedSummary(rawError: string, t: Translate): string | null {
  if (!isLockedWorktreeRemovalError(rawError)) {
    return null
  }
  const lockReason = getLockedWorktreeRemovalReason(rawError)
  return lockReason
    ? t(
        'worktree.delete.lockedWithReason',
        'Locked by Git ({{reason}}). Run git worktree unlock <worktree-path>, then retry.',
        { reason: lockReason }
      )
    : t(
        'worktree.delete.lockedNoReason',
        'Locked by Git. Run git worktree unlock <worktree-path>, then retry.'
      )
}

export function DeleteWorktreeError({
  message,
  rawMessage,
  canForceDelete,
  forceDeleteReason,
  sessionRefusal,
  archiveRefusal
}: {
  message: string
  /** Unformatted/untranslated host or git error used for classification before display copy rewrites it. */
  rawMessage?: string | null
  canForceDelete: boolean
  forceDeleteReason?: WorktreeForceDeleteReason | null
  /** A decided session or archive refusal: its text markers never pick the summary. */
  sessionRefusal?: boolean
  archiveRefusal?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const authoritativeError = rawMessage ?? message
  const decidedRefusal = sessionRefusal === true || archiveRefusal === true
  const isSubmodule =
    forceDeleteReason === 'submodules' ||
    (!decidedRefusal && isSubmoduleWorktreeRemovalRefusal(authoritativeError))
  // The stored session reason comes only from validated provenance, so it leads.
  const resolvedReason =
    forceDeleteReason === 'running-agent-session' && canForceDelete
      ? 'running-agent-session'
      : isSubmodule
        ? 'submodules'
        : !canForceDelete
          ? null
          : decidedRefusal
            ? (forceDeleteReason ?? null)
            : (classifyWorktreeForceDeleteReason(authoritativeError) ?? forceDeleteReason ?? null)
  const reasonSummary = getForceDeleteSummary(resolvedReason, canForceDelete, t)
  const lockedSummary =
    reasonSummary || decidedRefusal ? null : getLockedSummary(authoritativeError, t)
  const detachCause = reasonSummary || lockedSummary ? null : stripDetachPrefix(message, t)
  const summary = reasonSummary ?? lockedSummary ?? detachCause ?? message
  const detailsText = authoritativeError
  const showDetails = summary !== detailsText

  return (
    <div className="min-w-0 space-y-1.5 pb-2">
      <DialogError>
        <span className="block min-w-0 whitespace-pre-wrap break-words">{summary}</span>
      </DialogError>
      {showDetails ? (
        <DialogDisclosure
          label={t('worktree.delete.showDetails', 'Show details')}
          variant="code"
          status="muted"
        >
          <p className="whitespace-pre-wrap break-words">{detailsText}</p>
        </DialogDisclosure>
      ) : null}
    </div>
  )
}
