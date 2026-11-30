// When a followed forked command is read again, and when its drain ends.

import type { ClaudeForkedTranscriptRead } from './claude-forked-command-transcript-file'
import type { ClaudeFollowedFork, ClaudeForkedCommandRoute } from './claude-forked-command-follow'
import { claudeText } from '../structured/journal/claude-structured-item-translation'

/** After success, the report is read once the file has not grown for this long... */
export const CLAUDE_FORKED_QUIET_MS = 750
/** ...or this long after the success, whichever comes first. */
export const CLAUDE_FORKED_FINAL_WINDOW_MS = 3_000
/** How often a followed transcript is read again while it grows, and after success. */
export const CLAUDE_FORKED_REREAD_MS = 250
/** Rereads before the file opens back off to this. */
const BACKOFF_MAX_MS = 2_000

/** When to read next: at once for bytes on disk, soon while it grows or drains, backed off until
 *  its file opens, and once idle only on a change, its success or its expiry. */
export function claudeFollowedForkDelay(
  followed: ClaudeFollowedFork,
  read: ClaudeForkedTranscriptRead,
  untilExpiry: number
): number {
  followed.idleReads = read.grew || followed.drain ? 0 : followed.idleReads + 1
  if ((read.more || followed.woken) && !followed.pending) {
    followed.woken = false
    return 0
  }
  if (followed.idleReads === 0 || followed.pending) {
    return CLAUDE_FORKED_REREAD_MS
  }
  return followed.cursor
    ? Math.max(0, untilExpiry)
    : Math.min(CLAUDE_FORKED_REREAD_MS * 2 ** followed.idleReads, BACKOFF_MAX_MS)
}

export function defaultClaudeForkedTimer(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms)
  timer.unref?.()
  return () => clearTimeout(timer)
}

/** The same start delivered again; any other start of a followed task replaces what was followed. */
export function isSameClaudeForkedStart(
  followed: ClaudeFollowedFork,
  message: Record<string, unknown>
): boolean {
  const uuid = claudeText(message.uuid)
  return uuid !== null && uuid === followed.startUuid && followed.drain === null
}

export function sameClaudeForkedRoute(
  route: ClaudeForkedCommandRoute | null,
  followed: ClaudeForkedCommandRoute
): boolean {
  return (
    route !== null &&
    route.providerSessionId === followed.providerSessionId &&
    route.projectsDir === followed.projectsDir &&
    route.cwd === followed.cwd
  )
}

/** After its success: whether this read ends the drain. Past the window, bytes already on disk are
 *  still read; a file not found or opened yet is not quiet, so only the window ends that wait. */
export function claudeFollowedForkSettles(
  followed: ClaudeFollowedFork,
  read: ClaudeForkedTranscriptRead,
  at: number
): boolean {
  const drain = followed.drain
  if (!drain) {
    return false
  }
  if (read.grew) {
    drain.lastGrowth = at
  }
  const settled =
    (followed.cursor !== null && at - drain.lastGrowth >= CLAUDE_FORKED_QUIET_MS) ||
    at >= drain.at + CLAUDE_FORKED_FINAL_WINDOW_MS
  return !read.more && settled
}

/** A task notification for a followed fork: a repeat of its success, its matching success (start
 *  the drain), or anything else (end the follow). */
export function claudeForkedNotification(
  followed: ClaudeFollowedFork,
  message: Record<string, unknown>,
  current: boolean
): 'repeat' | 'drain' | 'end' {
  const runId = claudeText(message.run_id)
  const uuid = claudeText(message.uuid)
  if (followed.drain !== null && uuid !== null && uuid === followed.drain.uuid) {
    return 'repeat'
  }
  return message.status !== 'completed' ||
    !current ||
    followed.drain !== null ||
    (runId !== null && followed.runId !== null && runId !== followed.runId)
    ? 'end'
    : 'drain'
}
