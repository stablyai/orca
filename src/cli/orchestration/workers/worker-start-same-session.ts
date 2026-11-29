import { RuntimeClientError } from '../../runtime/connection/types'

/** Flags a retry in the retained session cannot take: it keeps that session's agent and workspace. */
const EXCLUDED = [
  'terminal',
  'agent',
  'model',
  'effort',
  'spec',
  'spec-file',
  'name',
  'repo',
  'base-branch',
  'display-name',
  'comment',
  'setup',
  'item'
] as const

/** `--same-session`, checked here before any call: a value (`=false`) or a combination the start
 *  refuses anyway is an error, never a silent reuse or a wasted status read. */
export function readSameSessionFlag(flags: Map<string, string | boolean>): boolean {
  const value = flags.get('same-session')
  if (value === undefined) {
    return false
  }
  if (value !== true) {
    throw new RuntimeClientError('invalid_argument', '--same-session does not take a value.')
  }
  const worktree = flags.get('worktree')
  const excluded: string[] = EXCLUDED.filter((flag) => flags.has(flag))
  // `current` names this computer's workspace; the session's own is used when --worktree is omitted.
  if (worktree === 'current' || worktree === 'new-child' || worktree === 'new-top-level') {
    excluded.push('worktree')
  }
  if (!flags.has('on') || !flags.has('retry-of') || !flags.has('task') || excluded.length > 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--same-session needs --on, --task and --retry-of, and keeps the retained agent and workspace${
        excluded.length > 0
          ? `, so it cannot be combined with ${excluded.map((flag) => `--${flag}`).join(', ')}`
          : ''
      }.`
    )
  }
  return true
}
