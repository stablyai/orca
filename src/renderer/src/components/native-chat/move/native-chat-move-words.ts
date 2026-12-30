import { joinSentences } from '#shared/text/sentence-joining'
import type { Translate } from '@/i18n/use-translate'
import type { ChatMoveResult } from '#shared/rpc-contract/chat-move/chat-move-start'

export type ChatMoveReason = NonNullable<ChatMoveResult['reason']>

/** Why no computer can take this chat now: one sentence in place of the window's own. */
export function chatMoveBlockedWords(reason: ChatMoveReason, t: Translate): string | undefined {
  const words: Partial<Record<ChatMoveReason, string>> = {
    'no-remote': t(
      'components.native-chat.move.blocked.noRemote',
      'This chat can’t move: its project has no Git remote.'
    ),
    task: t(
      'components.native-chat.move.blocked.task',
      'This chat can’t move while it works on a task for another chat.'
    ),
    workers: t(
      'components.native-chat.move.blocked.workers',
      'This chat can’t move while its workers are running.'
    ),
    mail: t(
      'components.native-chat.move.blocked.mail',
      'This chat can’t move: a message from another agent is waiting.'
    ),
    rewind: t('components.native-chat.move.blocked.rewind', 'Wait for the rewind to finish.'),
    command: t(
      'components.native-chat.move.blocked.command',
      'Wait for the /compact or /clear to finish.'
    )
  }
  return words[reason]
}

/** Why this computer can't take the chat, under its name. */
export function chatMoveComputerWords(
  reason: ChatMoveReason,
  { agent, here, t }: { agent: string; here: string; t: Translate }
): string {
  const words: Partial<Record<ChatMoveReason, string>> = {
    offline: t('components.native-chat.move.computer.offline', 'Not connected.'),
    'needs-update': t('components.native-chat.move.computer.needsUpdate', 'Needs an Orca update.'),
    updating: t('components.native-chat.move.computer.updating', 'Updating Orca…'),
    'project-missing': t(
      'components.native-chat.move.computer.projectMissing',
      'Project not found.'
    ),
    'project-ambiguous': t(
      'components.native-chat.move.computer.projectAmbiguous',
      'Project in several folders.'
    ),
    'signed-out': t('components.native-chat.move.computer.signedOut', '{{agent}} signed out.', {
      agent
    }),
    'not-installed': t(
      'components.native-chat.move.computer.notInstalled',
      '{{agent}} not installed.',
      {
        agent
      }
    ),
    'this-computer-first': t(
      'components.native-chat.move.computer.thisFirst',
      'Move to {{computer}} first.',
      {
        computer: here
      }
    ),
    unsupported: t('components.native-chat.move.computer.wsl', 'Project is in WSL.'),
    'git-too-old': t('components.native-chat.move.computer.oldGit', 'Needs a newer Git.')
  }
  return words[reason] ?? t('components.native-chat.move.computer.unknown', 'Couldn’t check.')
}

/** The line above the message box after a move that did not happen. `server` is the end that isn't
 *  this computer; a reason that could be either end's names none. */
export function chatMoveFailedWords(
  reason: ChatMoveReason | undefined,
  { agent, computer, server, t }: { agent: string; computer: string; server: string; t: Translate }
): string {
  const words: Partial<Record<ChatMoveReason, string>> = {
    offline: t(
      'components.native-chat.move.failed.offline',
      'Couldn’t move to {{computer}}: it went offline.',
      { computer }
    ),
    updating: t(
      'components.native-chat.move.failed.updating',
      'Couldn’t move: {{computer}} is updating.',
      { computer: server }
    ),
    'needs-update': t(
      'components.native-chat.move.failed.needsUpdate',
      'Couldn’t move: {{computer}} needs an Orca update.',
      { computer: server }
    ),
    'signed-out': t(
      'components.native-chat.move.failed.signedOut',
      'Couldn’t move: {{agent}} is signed out on {{computer}}.',
      { agent, computer }
    ),
    'not-installed': t(
      'components.native-chat.move.failed.notInstalled',
      'Couldn’t move: {{agent}} isn’t installed on {{computer}}.',
      { agent, computer }
    ),
    'project-missing': t(
      'components.native-chat.move.failed.projectMissing',
      'Couldn’t move: the project wasn’t found on {{computer}}.',
      { computer }
    ),
    merge: t('components.native-chat.move.failed.merge', 'Couldn’t move: finish the merge first.'),
    rebase: t(
      'components.native-chat.move.failed.rebase',
      'Couldn’t move: finish the rebase first.'
    ),
    filter: t(
      'components.native-chat.move.failed.largeFiles',
      'Couldn’t move: commit and push the large files first.'
    ),
    submodule: t(
      'components.native-chat.move.failed.submodule',
      'Couldn’t move: commit and push the submodule changes first.'
    ),
    detached: t(
      'components.native-chat.move.failed.detached',
      'Couldn’t move: check out a branch first.'
    ),
    files: t(
      'components.native-chat.move.failed.files',
      'Couldn’t move: some files can’t be copied.'
    ),
    size: t(
      'components.native-chat.move.failed.size',
      'Couldn’t move: the chat or its changes are too large.'
    ),
    disk: t('components.native-chat.move.failed.disk', 'Couldn’t move: not enough disk space.'),
    'git-too-old': t('components.native-chat.move.failed.oldGit', 'Couldn’t move: Git is too old.'),
    changed: t(
      'components.native-chat.move.failed.changed',
      'Couldn’t move: the chat changed while it was being copied.'
    ),
    rewind: t(
      'components.native-chat.move.failed.chatChanged',
      'Couldn’t move: the chat has changed.'
    ),
    command: t(
      'components.native-chat.move.failed.chatChanged',
      'Couldn’t move: the chat has changed.'
    ),
    agent: t('components.native-chat.move.failed.agent', 'Couldn’t move: {{agent}} didn’t stop.', {
      agent
    }),
    commands: t(
      'components.native-chat.move.failed.commands',
      'Couldn’t move: a command may still be running.'
    )
  }
  // On the way back it is the other end that went offline, so the line only says it didn't work.
  const known = reason === 'offline' && server !== computer ? undefined : reason
  return (
    (known && (words[known] ?? chatMoveBlockedWords(known, t))) ??
    t('components.native-chat.move.failed.unknown', 'Couldn’t move to {{computer}}.', { computer })
  )
}

/** What goes along and what stays, before the person presses Move. `stays` is a server's name. */
export function chatMoveSentence(
  facts: { project: boolean; cleared: boolean; largeFiles: boolean } | undefined,
  stays: string | null,
  t: Translate
): string {
  if (facts && !facts.project) {
    return t('components.native-chat.move.says.noProject', 'The chat moves without its files.')
  }
  const moves = t(
    'components.native-chat.move.says.moves',
    'The chat moves with its branch and uncommitted changes.'
  )
  const cleared = facts?.cleared === true
  const large = facts?.largeFiles === true
  const computer = stays ?? ''
  const rest = stays
    ? cleared && large
      ? t(
          'components.native-chat.move.says.staysThereClearedLarge',
          'Ignored files like .env and messages before /clear stay on {{computer}}; large files come as placeholders.',
          { computer }
        )
      : cleared
        ? t(
            'components.native-chat.move.says.staysThereCleared',
            'Ignored files like .env and messages before /clear stay on {{computer}}.',
            { computer }
          )
        : large
          ? t(
              'components.native-chat.move.says.staysThereLarge',
              'Ignored files like .env stay on {{computer}}; large files come as placeholders.',
              { computer }
            )
          : t(
              'components.native-chat.move.says.staysThere',
              'Ignored files like .env stay on {{computer}}.',
              { computer }
            )
    : cleared && large
      ? t(
          'components.native-chat.move.says.staysHereClearedLarge',
          'Ignored files like .env and messages before /clear stay here; large files come as placeholders.'
        )
      : cleared
        ? t(
            'components.native-chat.move.says.staysHereCleared',
            'Ignored files like .env and messages before /clear stay here.'
          )
        : large
          ? t(
              'components.native-chat.move.says.staysHereLarge',
              'Ignored files like .env stay here; large files come as placeholders.'
            )
          : t('components.native-chat.move.says.staysHere', 'Ignored files like .env stay here.')
  return joinSentences([moves, rest])
}
