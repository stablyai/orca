import type { AgentSessionRewindCheckpointUnavailableReason } from '../../../../../src/shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindNotice } from '../../../../../src/shared/agent-session/lifecycle/rewind/agent-session-rewind-request'
import { translate } from '../../../i18n/mobile-i18n'

const copy = {
  unsupported: () =>
    translate('chat.rewind.unsupported', "This chat can't go back to an earlier message."),
  'history-not-paginated': () =>
    translate(
      'chat.rewind.historyNotPaginated',
      "This older Codex chat can't go back to an earlier message. Start a new chat to use Rewind to here."
    ),
  busy: () => translate('chat.rewind.busy', 'Available when chat is idle'),
  'stale-epoch': () =>
    translate(
      'chat.rewind.staleEpoch',
      'The conversation changed. Review the latest messages and try again.'
    ),
  'invalid-target': () =>
    translate(
      'chat.rewind.invalidTarget',
      "The conversation can't go back to this message. Nothing was changed."
    ),
  'history-limit': () =>
    translate(
      'chat.rewind.historyLimit',
      'This conversation is too long to go back in. Nothing was changed.'
    ),
  'provider-refused': () =>
    translate('chat.rewind.providerRefused', "The agent couldn't go back to this message."),
  'proof-mismatch': () =>
    translate(
      'chat.rewind.proofMismatch',
      "The agent's history didn't match this chat. Check the conversation before continuing."
    ),
  'outcome-unknown': () =>
    translate(
      'chat.rewind.outcomeUnknown',
      "Orca couldn't confirm whether the conversation went back to an earlier message. It checks before your next message is sent."
    ),
  refused: () =>
    translate(
      'chat.rewind.refused',
      "Orca couldn't go back to this message. Check the conversation before continuing."
    ),
  unavailable: () =>
    translate('chat.rewind.unavailable', 'Wait for the chat to finish connecting.'),
  'returned-unknown': () =>
    translate(
      'chat.rewind.outcomeUnknownReturned',
      "Orca couldn't confirm whether the conversation went back to this message. Your message is back in the composer, and Orca checks the conversation before your next message is sent."
    ),
  timeout: () =>
    translate(
      'chat.rewind.timeout',
      "The chat didn't update after going back to this message. Reopen it to see the latest."
    ),
  pending: () =>
    translate(
      'chat.rewind.pending',
      'Wait for the conversation to go back to the earlier message.'
    ),
  'checkpoint-unavailable': () =>
    translate(
      'chat.rewind.checkpointUnavailable',
      'The file snapshot for this message is no longer available. Nothing was changed.'
    ),
  'workspace-busy': () =>
    translate(
      'chat.rewind.workspaceBusy',
      'Another chat is active in this workspace. Stop it first to rewind files, or keep file changes.'
    ),
  'git-index-locked': () =>
    translate(
      'chat.rewind.gitIndexLocked',
      'Git is busy in this workspace (.git/index.lock is held). Wait for the other Git operation to finish and try again.'
    ),
  'file-restore-failed': () =>
    translate(
      'chat.rewind.fileRestoreFailed',
      'Orca could not restore the workspace files for this message. Nothing was changed.'
    ),
  'files-restore-failed-after-rewind': () =>
    translate(
      'chat.rewind.filesRestoreFailedAfterRewind',
      'Chat was rewound, but workspace files could not be restored. File changes on disk were kept.'
    ),
  'files-restore-partial-after-rewind': () =>
    translate(
      'chat.rewind.filesRestorePartialAfterRewind',
      'Chat was rewound, but workspace file restore and rollback did not finish cleanly. A backup of your previous files was kept on disk.'
    )
} satisfies Record<AgentSessionRewindNotice, () => string>

export function sayMobileNativeChatRewind(notice: AgentSessionRewindNotice): string {
  return copy[notice]()
}

const unavailableCopy: Partial<Record<AgentSessionRewindNotice, (t: typeof translate) => string>> =
  {
    'history-not-paginated': (t) =>
      t(
        'chat.rewind.historyNotPaginated',
        "This older Codex chat can't go back to an earlier message. Start a new chat to use Rewind to here."
      ),
    unavailable: (t) => t('chat.rewind.unavailable', 'Wait for the chat to finish connecting.'),
    'outcome-unknown': (t) =>
      t(
        'chat.rewind.outcomeUnknown',
        "Orca couldn't confirm whether the conversation went back to an earlier message. It checks before your next message is sent."
      ),
    'history-limit': (t) =>
      t(
        'chat.rewind.historyLimit',
        'This conversation is too long to go back in. Nothing was changed.'
      ),
    refused: (t) =>
      t(
        'chat.rewind.refused',
        "Orca couldn't go back to this message. Check the conversation before continuing."
      )
  }

/** Reactive render-path copy for why Edit & resend / Rewind is unavailable on a message. */
export function sayMobileNativeChatRewindUnavailable(
  notice: AgentSessionRewindNotice,
  t: typeof translate = translate
): string {
  return (
    unavailableCopy[notice]?.(t) ??
    t('chat.rewind.unsupported', "This chat can't go back to an earlier message.")
  )
}

export function sayMobileNativeChatRewindCheckpointUnavailable(
  reason: AgentSessionRewindCheckpointUnavailableReason,
  t: typeof translate = translate
): string {
  switch (reason) {
    case 'non-git':
      return t('chat.rewind.unavailableNonGit', 'This folder is not a Git repository.')
    case 'workspace-busy':
      return t(
        'chat.rewind.unavailableWorkspaceBusy',
        'Another chat is active in this workspace. Stop it first to rewind files.'
      )
    case 'capture-failed':
      return t(
        'chat.rewind.unavailableCaptureFailed',
        'The file snapshot for this message could not be saved.'
      )
    case 'no-checkpoint':
      return t(
        'chat.rewind.unavailableNoCheckpoint',
        'No file snapshot was saved for this message.'
      )
    case 'checkpoint-unavailable':
    case 'unsupported':
      return t(
        'chat.rewind.unavailableExpired',
        'The file snapshot for this message is no longer available.'
      )
  }
}
