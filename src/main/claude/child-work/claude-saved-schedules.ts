import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import { isPlainRecord } from '#shared/validation/plain-record'
import { track } from '../../telemetry/client'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import {
  hasClaudeScheduleList,
  type ClaudeLiveSchedules,
  type ClaudeSchedulesAdoptResult
} from './claude-live-schedules'

/** Durable job ids in `<cwd>/.claude/scheduled_tasks.json` for `providerSessionId`; `[]` if absent, `null` if unreadable. */
export async function readSavedClaudeSchedules(
  cwd: string,
  providerSessionId: string
): Promise<string[] | null> {
  if (!cwd) {
    return null
  }
  let raw: string
  try {
    raw = await readFile(windowsFsPath(join(cwd, '.claude', 'scheduled_tasks.json')), 'utf8')
  } catch (error: unknown) {
    const code = isPlainRecord(error) ? error.code : undefined
    return code === 'ENOENT' || code === 'ENOTDIR' ? [] : null
  }
  try {
    const parsed: unknown = JSON.parse(withoutByteOrderMark(raw))
    if (!isPlainRecord(parsed) || !Array.isArray(parsed.tasks)) {
      return null
    }
    const ids: string[] = []
    for (const entry of parsed.tasks) {
      if (!isPlainRecord(entry)) {
        return null
      }
      if (entry.createdBySessionId === providerSessionId) {
        ids.push(typeof entry.id === 'string' && entry.id.length > 0 ? entry.id : '')
      }
    }
    return ids
  } catch {
    return null
  }
}

export function reportClaudeSchedulesRead(
  start: 'resumed' | 'kept',
  result: ClaudeSchedulesAdoptResult | 'ask_failed'
): void {
  try {
    track('claude_schedules_read', { start, result })
  } catch {
    // Telemetry must never interrupt session startup.
  }
}

export async function adoptClaudeStartupSchedules(input: {
  schedules: ClaudeLiveSchedules
  cwd: string
  providerSessionId: string
  start: 'resumed' | 'kept'
  answer: unknown
  isCurrent?: () => boolean
}): Promise<void> {
  if (!input.schedules.unknown) {
    return
  }
  const savedJobs = hasClaudeScheduleList(input.answer)
    ? await readSavedClaudeSchedules(input.cwd, input.providerSessionId)
    : []
  if (input.isCurrent && !input.isCurrent()) {
    return
  }
  const result = input.schedules.adopt(input.answer, savedJobs)
  if (result) {
    reportClaudeSchedulesRead(input.start, result)
  }
}
