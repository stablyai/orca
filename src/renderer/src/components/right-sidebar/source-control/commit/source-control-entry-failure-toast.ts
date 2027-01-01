import { toast } from 'sonner'
import { isBackendOutcomeUnknown } from '#shared/backend/backend-document-ipc'
import { translate } from '@/i18n/i18n'
import { outcomeUnknownText } from '@/runtime/errors/ipc-error'
import { readGitCommandFailureMessage } from './git-command-failure-message'
import { useAppStore } from '@/store/index'
import { isSourceControlScopeMounted } from '../panel/worktree-scope'

export type SourceControlEntryOperation = 'stage' | 'unstage' | 'discard'

const ENTRY_FAILURE_TOAST_ID = 'source-control-entry-mutation'

// A mounted folder section shows the worktree even when the folder workspace is the active one.
function entryRowsVisible(worktreeId: string | null): boolean {
  return (
    useAppStore.getState().activeWorktreeId === worktreeId ||
    isSourceControlScopeMounted(worktreeId)
  )
}

type EntryFailure = { worktreeId: string | null }

let shownEntryFailure: EntryFailure | null = null

/** Read when an attempt starts: its success may clear only the failure already shown for its worktree. */
export function getShownSourceControlEntryFailure(worktreeId: string | null): EntryFailure | null {
  return shownEntryFailure?.worktreeId === worktreeId ? shownEntryFailure : null
}

/** Dismiss this exact failure; one raised since then keeps the shared slot. */
export function dismissSourceControlEntryFailureToast(failure: EntryFailure | null): void {
  if (!failure || shownEntryFailure !== failure) {
    return
  }
  shownEntryFailure = null
  toast.dismiss(ENTRY_FAILURE_TOAST_ID)
}

function entryFailureTitle(
  operation: SourceControlEntryOperation,
  filePath: string,
  deletesFile: boolean
): string {
  switch (operation) {
    case 'stage':
      return translate(
        'auto.components.right.sidebar.SourceControl.entryStageFailed',
        'Failed to stage “{{value0}}”',
        { value0: filePath }
      )
    case 'unstage':
      return translate(
        'auto.components.right.sidebar.SourceControl.entryUnstageFailed',
        'Failed to unstage “{{value0}}”',
        { value0: filePath }
      )
    case 'discard':
      return deletesFile
        ? translate(
            'auto.components.right.sidebar.SourceControl.entryDeleteFailed',
            'Failed to delete “{{value0}}”',
            { value0: filePath }
          )
        : translate(
            'auto.components.right.sidebar.SourceControl.entryDiscardFailed',
            'Failed to discard “{{value0}}”',
            { value0: filePath }
          )
  }
}

/** Report row failures after navigation with their workspace name and no stale actions; bulk callers aggregate separately. */
export function showSourceControlEntryFailureToast({
  operation,
  filePath,
  deletesFile = false,
  error,
  worktreeId,
  worktreeName,
  onRetry
}: {
  operation: SourceControlEntryOperation
  filePath: string
  /** True when this discard deletes the file rather than restoring it — see `discard-confirmation`. */
  deletesFile?: boolean
  error: unknown
  /** The worktree the failed attempt ran against. */
  worktreeId: string | null
  /** Shown only when the toast no longer belongs to the active worktree. */
  worktreeName: string | null
  onRetry?: () => void
}): void {
  const isActiveWorktree = useAppStore.getState().activeWorktreeId === worktreeId
  const mayBeDone = isBackendOutcomeUnknown(error)
  const subject = mayBeDone ? filePath : entryFailureTitle(operation, filePath, deletesFile)
  const shownSubject =
    isActiveWorktree || !worktreeName
      ? subject
      : translate(
          'auto.components.right.sidebar.SourceControl.entryFailedInWorkspace',
          '{{value0}} in {{value1}}',
          { value0: subject, value1: worktreeName }
        )
  const offerRetry = Boolean(onRetry) && entryRowsVisible(worktreeId) && !mayBeDone
  const failure: EntryFailure = { worktreeId }
  shownEntryFailure = failure
  toast.error(mayBeDone ? outcomeUnknownText() : shownSubject, {
    id: ENTRY_FAILURE_TOAST_ID,
    description: mayBeDone ? shownSubject : readGitCommandFailureMessage(error),
    // Allow time to read the path and reach Retry before Sonner dismisses the toast.
    duration: offerRetry ? 10000 : undefined,
    action:
      offerRetry && onRetry
        ? {
            label: translate('auto.components.right.sidebar.SourceControl.286dbda4d6', 'Retry'),
            onClick: (event) => {
              // Own dismissal instead of Sonner's delayed ID removal, which could erase a fast retry failure in the same slot.
              event.preventDefault()
              if (!entryRowsVisible(worktreeId)) {
                dismissSourceControlEntryFailureToast(failure)
                return
              }
              onRetry()
            }
          }
        : undefined
  })
}
