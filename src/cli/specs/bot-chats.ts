import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_CHAT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'chats', 'place'],
    summary: "Show or set the chat that lists a worktree in the bot owner's sidebar",
    usage: 'orca bot chats place --bot <name> --worktree <id> [--chat <chat-id|auto>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'worktree', 'chat'],
    notes: [
      'Use the exact worktree id from orca worktree ps on the bot’s host. Select a paired server with --environment. The worktree must already be under this bot.',
      'Omit --chat to inspect the saved choice. Pass a chat id from orca bot chats to keep the worktree there, or auto to follow new dispatches again.',
      'Only the sidebar changes. Tasks, approvals and replies stay with the chat that dispatched them.'
    ],
    examples: ['orca bot chats place --bot ranger --worktree <id> --chat auto']
  },
  {
    path: ['bot', 'chats', 'open'],
    summary: "Open one of a bot's chats in its tab bar, by the id `orca bot chats` prints",
    usage: 'orca bot chats open <chat-id> [--bot <name>] [--focus] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'chat', 'focus'],
    positionalArgs: ['chat'],
    notes: [
      'A bot lives on the computer that runs the command, in ~/.orca/bots/<name>.',
      "Gives a chat its tab in the bot's home again, with its history. That works for a running chat that is not shown (an Orca restart can drop its tab) and for most closed chats, such as a task chat Orca closed once its task finished. --focus also makes it the active tab in the host's Orca window.",
      'The id may carry its chat: prefix. `orca bot chats --all` lists closed chats with their ids.'
    ],
    examples: ['orca bot chats open chat:orca_session_id:2f9e... --bot ranger --focus']
  }
]
