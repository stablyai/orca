import { BOT_TREE_FINISHED_SHOWN } from '../../shared/bots/bot-tree'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const BOT_TREE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'tree'],
    summary:
      'Show bots, their Home and side chats, the workers each chat started and the items linked to them',
    usage: 'orca bot tree [--bot <name|id>] [--all] [--active] [--full] [--orphans] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'all', 'active', 'full', 'orphans'],
    booleanFlags: ['all', 'active', 'full', 'orphans'],
    notes: [
      "Without --bot it shows the bot whose chat runs the command. --all shows every bot on this host; another host's bots need --environment.",
      `Running workers and each chat's last ${BOT_TREE_FINISHED_SHOWN} finished ones show; --full adds the rest, closed chats, closed items, paths and every id. --active keeps only what is running or waiting.`,
      '--orphans keeps only broken associations: a chat that is gone, a Dispatch with no creator or no worker record, a local workspace missing from disk, or an item linking a Dispatch that does not exist.',
      'A worker is its chat session (else its terminal pane), listed once across Dispatches. Its state is its latest Dispatch’s, so a kept session that is idle still reads done.',
      'A worker shows its own name (chat name or tab rename) before its Task title, and the note it last recorded. Names can repeat; act on ids.',
      'The path is the workspace the worker was given. cwd is the directory its terminal last reported (at its shell prompt); chat, remote-server and finished workers show unknown.'
    ],
    examples: ['orca bot tree --active', 'orca bot tree --all --full --json']
  }
]
