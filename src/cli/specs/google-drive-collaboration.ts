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
  },
  {
    path: ['drive', 'resolve'],
    summary: 'Resolve an existing Drive or Google Docs comment',
    usage: 'orca drive resolve <file> <comment-id> [--account <email>] [--json]',
    allowedFlags: [...CLI_GLOBAL_FLAGS, 'account', 'ref', 'comment-id'],
    positionalArgs: ['ref', 'comment-id'],
    notes: [
      ACCOUNT,
      COMMENT,
      'Records a resolution in the thread; it does not delete the discussion.'
    ],
    examples: ['orca drive resolve 1AbC…xyz AAABBB']
  },
  {
    path: ['drive', 'revisions'],
    summary: 'List the revision history available for a Drive file',
    usage:
      'orca drive revisions <file> [--limit <n>] [--page <token>] [--account <email>] [--json]',
    allowedFlags: [...CLI_GLOBAL_FLAGS, 'account', 'ref', 'limit', 'page'],
    positionalArgs: ['ref'],
    notes: [
      ACCOUNT,
      'Use a file id or its Google link. Lists 20 revisions by default (--limit up to 100); follow the next-page command to continue.',
      'Includes revision ids, modification times, authors, and binary file names and byte sizes when Google supplies them.',
      'Google may omit older Docs, Sheets and Slides revisions from the API; this is not necessarily the full history shown in their editors.'
    ],
    examples: ['orca drive revisions 1AbC…xyz --limit 50']
  }
]
