import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const ACCOUNT =
  'Uses the Google account connected on the host, or --account <email>. A bot must have access to that account.'
const COMMENT =
  'Use the file id or its Google link and the comment id. `orca docs read <doc>` shows ids beside open comments.'

export const GOOGLE_DRIVE_COLLABORATION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['drive', 'reply'],
    summary: 'Reply to an existing Drive or Google Docs comment',
    usage:
      'orca drive reply <file> <comment-id> --body <text> [--body-file <path|->] [--account <email>] [--json]',
    allowedFlags: [...CLI_GLOBAL_FLAGS, 'account', 'ref', 'comment-id', 'body', 'body-file'],
    positionalArgs: ['ref', 'comment-id'],
    notes: [ACCOUNT, COMMENT, 'Give --body or --body-file, up to 1,900 characters.'],
    examples: ['orca drive reply 1AbC…xyz AAABBB --body "Updated the figures in section 2."']
  }
]
