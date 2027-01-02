import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { nativeChatRewindOutcomeUnknownCopy } from '@/lib/agent-session/failure-text/native-chat-rewind-outcome-unknown-copy'
import type {
  AgentSessionRewindCheckpointUnavailableReason,
  AgentSessionRewindPartlyRestored
} from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindNotice } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind-request'

const copy = {
  unsupported: () =>
    translate(
      'components.native-chat.rewind.unsupported',
      "This chat can't go back to an earlier message."
    ),
  'history-not-paginated': () =>
    translate(
      'components.native-chat.rewind.historyNotPaginated',
      "This older Codex chat can't go back to an earlier message. Start a new chat to use Rewind to here."
    ),
  busy: () => translate('components.native-chat.rewind.busy', 'Available when chat is idle'),
  'stale-epoch': () =>
    translate(
      'components.native-chat.rewind.staleEpoch',
      'The conversation changed. Review the latest messages and try again.'
    ),
  'invalid-target': () =>
    translate(
      'components.native-chat.rewind.invalidTarget',
      "The conversation can't go back to this message. Nothing was changed."
    ),
  'history-limit': () =>
    translate(
      'components.native-chat.rewind.historyLimit',
      'This conversation is too long to go back in. Nothing was changed.'
    ),
  'provider-refused': () =>
    translate(
      'components.native-chat.rewind.providerRefused',
      "The agent couldn't go back to this message."
    ),
  'proof-mismatch': () =>
    translate(
      'components.native-chat.rewind.proofMismatch',
      "The agent's history didn't match this chat. Check the conversation before continuing."
    ),
  'outcome-unknown': nativeChatRewindOutcomeUnknownCopy,
  refused: () =>
    translate(
      'components.native-chat.rewind.refused',
      "Orca couldn't go back to this message. Check the conversation before continuing."
    ),
  unavailable: () =>
    translate(
      'components.native-chat.rewind.unavailable',
      'Wait for the chat to finish connecting.'
    ),
  'returned-unknown': () =>
    translate(
      'components.native-chat.rewind.outcomeUnknownReturned',
      "Orca couldn't confirm whether the conversation went back to this message. Your message is back in the composer, and Orca checks the conversation before your next message is sent."
    ),
  timeout: () =>
    translate(
      'components.native-chat.rewind.timeout',
      "The chat didn't update after going back to this message. Reopen it to see the latest."
    ),
  pending: () =>
    translate(
      'components.native-chat.rewind.pending',
      'Wait for the conversation to go back to the earlier message.'
    ),
  'checkpoint-unavailable': () =>
    translate(
      'components.native-chat.rewind.checkpointUnavailable',
      'The file snapshot for this message is no longer available. Nothing was changed.'
    ),
  'folder-changed': () =>
    translate(
      'components.native-chat.rewind.folderChanged',
      "Orca can't confirm this path still leads to the folder the snapshot was taken in. Nothing was changed."
    ),
  'folder-unverified': () =>
    translate(
      'components.native-chat.rewind.folderUnverified',
      "Orca couldn't check where this drive leads. Nothing was changed. Try again. If this keeps happening, restart or update Orca."
    ),
  'workspace-busy': () =>
    translate(
      'components.native-chat.rewind.workspaceBusy',
      'Another chat is active in this workspace. Stop it first to rewind files, or keep file changes.'
    ),
  'git-index-locked': () =>
    translate(
      'components.native-chat.rewind.gitIndexLocked',
      'Git is busy in this workspace (.git/index.lock is held). Wait for the other Git operation to finish and try again.'
    ),
  'file-restore-failed': () =>
    translate(
      'components.native-chat.rewind.fileRestoreFailed',
      'Orca could not restore the workspace files for this message. Nothing was changed.'
    ),
  'files-restore-failed-after-rewind': () =>
    translate(
      'components.native-chat.rewind.filesRestoreFailedAfterRewind',
      'Chat was rewound, but workspace files could not be restored. File changes on disk were kept.'
    ),
  'files-kept-after-rewind': () =>
    translate(
      'components.native-chat.rewind.filesKeptAfterRewind',
      "Some files were kept because Orca couldn't tell whether they were there before this message."
    ),
  'files-restore-partial-after-rewind': (left) =>
    left
      ? translate(
          'components.native-chat.rewind.filesPartlyRestored',
          'Chat was rewound, but the files in {{folder}} may be only partly restored. A backup of your previous files was kept in {{backupDir}}.',
          left
        )
      : translate(
          'components.native-chat.rewind.filesRestorePartialAfterRewind',
          'Chat was rewound, but workspace file restore and rollback did not finish cleanly. A backup of your previous files was kept on disk.'
        )
} satisfies Record<AgentSessionRewindNotice, (left?: AgentSessionRewindPartlyRestored) => string>

export function sayNativeChatRewind(
  notice: AgentSessionRewindNotice,
  left?: AgentSessionRewindPartlyRestored
): string {
  return copy[notice](left)
}

export function sayNativeChatRewindCheckpointUnavailable(
  reason: AgentSessionRewindCheckpointUnavailableReason
): string {
  switch (reason) {
    case 'non-git':
      return translate(
        'components.native-chat.rewind.unavailableNonGit',
        'This folder is not a Git repository.'
      )
    case 'folder-changed':
      return translate(
        'components.native-chat.rewind.unavailableFolderChanged',
        "Orca can't confirm this path still leads to the folder the snapshot was taken in."
      )
    case 'folder-unverified':
      return translate(
        'components.native-chat.rewind.unavailableFolderUnverified',
        "Orca couldn't check where this drive leads. Try again. If this keeps happening, restart or update Orca."
      )
    case 'workspace-busy':
      return translate(
        'components.native-chat.rewind.unavailableWorkspaceBusy',
        'Another chat is active in this workspace. Stop it first to rewind files.'
      )
    case 'capture-failed':
      return translate(
        'components.native-chat.rewind.unavailableCaptureFailed',
        'The file snapshot for this message could not be saved.'
      )
    case 'no-checkpoint':
      return translate(
        'components.native-chat.rewind.unavailableNoCheckpoint',
        'No file snapshot was saved for this message.'
      )
    case 'checkpoint-unavailable':
    case 'unsupported':
      return translate(
        'components.native-chat.rewind.unavailableExpired',
        'The file snapshot for this message is no longer available.'
      )
  }
}

/** What the confirmation asks: taking a message back, or undoing a compaction. */
export function nativeChatRewindPromptCopy(
  beforeCompaction: boolean | undefined,
  /** The dialog's reactive `t`, so its title follows the language. */
  t: Translate = translate
): {
  title: string
  description: string
} {
  return beforeCompaction
    ? {
        title: t('components.native-chat.rewind.compaction.title', 'Rewind to before compaction?'),
        description: t(
          'components.native-chat.rewind.compaction.description',
          'Discard the compaction and everything after it. The chat continues with the full conversation from before it.'
        )
      }
    : {
        title: t('components.native-chat.rewind.title', 'Rewind to here?'),
        description: t(
          'components.native-chat.rewind.confirmationBase',
          'Discard this message and everything after it. The message returns to the composer so you can edit and resend it.'
        )
      }
}
