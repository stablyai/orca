// @protected-copy
import { DialogDisclosure, DialogError } from '@/components/ui/dialog-parts'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  classifyWorktreeForceDeleteReason,
  getLockedWorktreeRemovalReason,
  isLockedWorktreeRemovalError,
  isStructuredSessionForceDeleteReason,
  isSubmoduleWorktreeRemovalRefusal,
  isUncheckedWorktreeRemovalRefusal,
  readUninitializedSubmoduleFile,
  PARTIAL_WORKTREE_REMOVAL_WARNING,
  type WorktreeForceDeleteReason
} from '#shared/worktree/removal/removal'
import {
  getSubmoduleRemovalRefusalCopy,
  getUncheckedRemovalRefusalCopy
} from './delete-worktree-toast'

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
    case 'running-agent-session-live':
      return t(
        'worktree.delete.forceReason.runningAgentSession',
        "Couldn't delete because an agent session is still running."
      )
    case 'running-agent-session':
      return t(
        'worktree.delete.forceReason.runningAgentSessionUnconfirmed',
        "Couldn't confirm all agent sessions have closed."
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

function getUncheckedSummary(canForceDelete: boolean, t: Translate): string {
  return canForceDelete
    ? getUncheckedRemovalRefusalCopy(t)
    : t(
        'worktree.delete.reason.uncheckedNoForce',
        "Orca couldn't check this workspace for uncommitted changes or submodules."
      )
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
  forceDeleteReason
}: {
  message: string
  /** Unformatted/untranslated host or git error used for classification before display copy rewrites it. */
  rawMessage?: string | null
  canForceDelete: boolean
  forceDeleteReason?: WorktreeForceDeleteReason | null
}): React.JSX.Element {
  const t = useTranslate()
  const authoritativeError = rawMessage ?? message
  // A stored session reason came from proof, so it outranks every cause re-derived from the text.
  const sessionReason = isStructuredSessionForceDeleteReason(forceDeleteReason)
    ? forceDeleteReason
    : null
  const isSubmodule =
    !sessionReason &&
    (isSubmoduleWorktreeRemovalRefusal(authoritativeError) || forceDeleteReason === 'submodules')
  const resolvedReason = isSubmodule
    ? 'submodules'
    : canForceDelete
      ? (sessionReason ??
        classifyWorktreeForceDeleteReason(authoritativeError) ??
        forceDeleteReason ??
        null)
      : null
  const reasonSummary =
    isSubmodule && isUncheckedWorktreeRemovalRefusal(authoritativeError)
      ? getUncheckedSummary(canForceDelete, t)
      : isSubmodule && canForceDelete && readUninitializedSubmoduleFile(authoritativeError)
        ? getSubmoduleRemovalRefusalCopy(authoritativeError, t)
        : getForceDeleteSummary(resolvedReason, canForceDelete, t)
  const lockedSummary =
    reasonSummary || sessionReason ? null : getLockedSummary(authoritativeError, t)
  const summary = reasonSummary ?? lockedSummary ?? message
  const detailsText = authoritativeError
  const showDetails =
    summary !== detailsText && !detailsText.startsWith(PARTIAL_WORKTREE_REMOVAL_WARNING)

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
