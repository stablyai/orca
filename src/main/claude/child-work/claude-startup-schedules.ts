import { join } from 'node:path'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'
import { track } from '../../telemetry/client'
import { keptClaudeAgentRelay } from '../relay/claude-kept-agent-connection'
import type { ClaudeSession } from '../structured/claude-structured-session-state'

const MAX_SAVED_SCHEDULES_BYTES = 1024 * 1024

/** Saved jobs are missing from Claude's own list, and any Claude in the folder may run them. */
async function readSavedSchedules(cwd: string): Promise<'none' | 'saved_job' | 'file_unreadable'> {
  try {
    const { handle, stats } = await openLocalRegularFile(
      join(cwd, '.claude', 'scheduled_tasks.json')
    )
    try {
      const raw = await readLocalFileBounded(handle, MAX_SAVED_SCHEDULES_BYTES, stats.size)
      const saved: unknown = JSON.parse(withoutByteOrderMark(raw.toString('utf8')))
      if (!isPlainRecord(saved) || !Array.isArray(saved.tasks)) {
        return 'file_unreadable'
      }
      return saved.tasks.length > 0 ? 'saved_job' : 'none'
    } finally {
      await handle.close()
    }
  } catch (error) {
    return isPlainRecord(error) && error.code === 'ENOENT' ? 'none' : 'file_unreadable'
  }
}

/** Learns a resumed or kept agent's schedules; on any doubt they stay unknown, which keeps it. */
export async function adoptClaudeStartupSchedules(
  session: Pick<ClaudeSession, 'connection' | 'schedules' | 'initialization'>
): Promise<void> {
  const { connection, schedules, initialization } = session
  if (!schedules.unlisted) {
    return
  }
  const kept = keptClaudeAgentRelay(connection)
  // An open subagent may be making one with a call the replay no longer brings; a crash hides which.
  if (
    kept &&
    (!kept.workCarried || kept.taskIds.some((taskId) => !kept.endedTaskIds.includes(taskId)))
  ) {
    return
  }
  const readResult = async () => {
    // A kept agent's first answer is from before the restart.
    const answer = await (kept ? kept.reinitialize() : connection.initializationResult())
    const inFlight = isPlainRecord(answer) ? answer.work_in_flight : null
    const list = isPlainRecord(inFlight) ? inFlight.session_cron_list : null
    if (!Array.isArray(list)) {
      return 'not_reported'
    }
    const saved = await readSavedSchedules(initialization.cwd)
    schedules.adopt(list, saved === 'none')
    return saved === 'none' && list.length > 0 ? 'has_timers' : saved
  }
  const result = await readResult().catch(() => 'ask_failed' as const)
  track('claude_schedules_read', { start: kept ? 'kept' : 'resumed', result })
}
