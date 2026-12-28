import type {
  AgentSessionRewindCheckpointUnavailableReason,
  AgentSessionRewindPartlyRestored
} from '../../../../../src/shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindNotice } from '../../../../../src/shared/agent-session/lifecycle/rewind/agent-session-rewind-request'
import { translate } from '../../../i18n/mobile-i18n'

const copy = {
  unsupported: (t) =>
    t('chat.rewind.unsupported', "This chat can't go back to an earlier message."),
  'history-not-paginated': (t) =>
    t(
      'chat.rewind.historyNotPaginated',
      "This older Codex chat can't go back to an earlier message. Start a new chat to use Rewind to here."
    ),
  busy: (t) => t('chat.rewind.busy', 'Available when chat is idle'),
  'stale-epoch': (t) =>
    t(
      'chat.rewind.staleEpoch',
      'The conversation changed. Review the latest messages and try again.'
    ),
  'invalid-target': (t) =>
    t(
      'chat.rewind.invalidTarget',
      "The conversation can't go back to this message. Nothing was changed."
    ),
  'history-limit': (t) =>
    t(
      'chat.rewind.historyLimit',
      'This conversation is too long to go back in. Nothing was changed.'
    ),
  'provider-refused': (t) =>
    t('chat.rewind.providerRefused', "The agent couldn't go back to this message."),
  'proof-mismatch': (t) =>
    t(
      'chat.rewind.proofMismatch',
      "The agent's history didn't match this chat. Check the conversation before continuing."
    ),
  'outcome-unknown': (t) =>
    t(
      'chat.rewind.outcomeUnknown',
      "Orca couldn't confirm whether the conversation went back to an earlier message. It checks before your next message is sent."
    ),
  refused: (t) =>
    t(
      'chat.rewind.refused',
      "Orca couldn't go back to this message. Check the conversation before continuing."
    ),
  unavailable: (t) => t('chat.rewind.unavailable', 'Wait for the chat to finish connecting.'),
  'returned-unknown': (t) =>
    t(
      'chat.rewind.outcomeUnknownReturned',
      "Orca couldn't confirm whether the conversation went back to this message. Your message is back in the composer, and Orca checks the conversation before your next message is sent."
    ),
  timeout: (t) =>
    t(
      'chat.rewind.timeout',
      "The chat didn't update after going back to this message. Reopen it to see the latest."
    ),
  pending: (t) =>
    t('chat.rewind.pending', 'Wait for the conversation to go back to the earlier message.'),
  'checkpoint-unavailable': (t) =>
    t(
      'chat.rewind.checkpointUnavailable',
      'The file snapshot for this message is no longer available. Nothing was changed.'
    ),
  'folder-changed': (t) =>
    t(
      'chat.rewind.folderChanged',
      "Orca can't confirm this drive letter still leads to the folder the snapshot was taken in. Nothing was changed."
    ),
  'folder-unverified': (t) =>
    t(
      'chat.rewind.folderUnverified',
      "Orca couldn't check where this drive leads. Nothing was changed. Try again. If this keeps happening, restart or update Orca."
    ),
  'workspace-busy': (t) =>
    t(
      'chat.rewind.workspaceBusy',
      'Another chat is active in this workspace. Stop it first to rewind files, or keep file changes.'
    ),
  'git-index-locked': (t) =>
    t(
      'chat.rewind.gitIndexLocked',
      'Git is busy in this workspace (.git/index.lock is held). Wait for the other Git operation to finish and try again.'
    ),
  'file-restore-failed': (t) =>
    t(
      'chat.rewind.fileRestoreFailed',
      'Orca could not restore the workspace files for this message. Nothing was changed.'
    ),
  'files-restore-failed-after-rewind': (t) =>
    t(
      'chat.rewind.filesRestoreFailedAfterRewind',
      'Chat was rewound, but workspace files could not be restored. File changes on disk were kept.'
    ),
  'files-kept-after-rewind': (t) =>
    t(
      'chat.rewind.filesKeptAfterRewind',
      "Some files were kept because Orca couldn't tell whether they were there before this message."
    ),
  'files-restore-partial-after-rewind': (t, left) =>
    left
      ? t(
          'chat.rewind.filesPartlyRestored',
          'Chat was rewound, but the files in {{folder}} may be only partly restored. A backup of your previous files was kept in {{backupDir}}.',
          left
        )
      : t(
          'chat.rewind.filesRestorePartialAfterRewind',
          'Chat was rewound, but workspace file restore and rollback did not finish cleanly. A backup of your previous files was kept on disk.'
        )
} satisfies Record<
  AgentSessionRewindNotice,
  (t: typeof translate, left?: AgentSessionRewindPartlyRestored) => string
>

export function sayMobileNativeChatRewind(
  notice: AgentSessionRewindNotice,
  t: typeof translate = translate,
  left?: AgentSessionRewindPartlyRestored
): string {
  return copy[notice](t, left)
}

export function sayMobileNativeChatRewindCheckpointUnavailable(
  reason: AgentSessionRewindCheckpointUnavailableReason,
  t: typeof translate = translate
): string {
  switch (reason) {
    case 'non-git':
      return t('chat.rewind.unavailableNonGit', 'This folder is not a Git repository.')
    case 'folder-changed':
      return t(
        'chat.rewind.unavailableFolderChanged',
        "Orca can't confirm this drive letter still leads to the folder the snapshot was taken in."
      )
    case 'folder-unverified':
      return t(
        'chat.rewind.unavailableFolderUnverified',
        "Orca couldn't check where this drive leads. Try again. If this keeps happening, restart or update Orca."
      )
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
