import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
export const BOT_CHAT_TARGET_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'chats', 'targets'],
    summary: 'List local bot chat providers and revisions, including group rooms',
    usage: 'orca bot chats targets [--json]',
    allowedFlags: [...GLOBAL_FLAGS]
  },
  {
    path: ['bot', 'chats', 'stage'],
    summary: 'Stage a different provider for the next regular message in one idle bot chat',
    usage:
      'orca bot chats stage --chat <session-id> [--scope bot|chat] --revision <revision> --agent <agent> [--model <model>] [--effort <level>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'chat', 'scope', 'revision', 'agent', 'model', 'effort'],
    notes: [
      'Use --scope bot with the home session and botRevision to update this bot and its available chats. Otherwise use the session id and revision from bot chats targets. The new provider can receive history. Switching Home can change future defaults. This sends no message.'
    ]
  }
]
