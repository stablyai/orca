import type { ProfileSaveStuckReason } from '#shared/telemetry/schemas/telemetry-app-event-schemas'
import { sqliteErrcode } from '../../../sqlite/sqlite-read-failure'
import { track } from '../../../telemetry/client'
import { PROFILE_STATE_WRITER_SLOW_WARNING_MS } from '../../profile-state/writer/profile-state-writer-slow-warning'
import type { StoreRuntimeState } from '../store-runtime-state'

const MAX_REPORTS_PER_UTC_DAY = 2
const MAX_CAUSE_DEPTH = 4

const REASON_BY_CODE: ReadonlyMap<unknown, ProfileSaveStuckReason> = new Map([
  ['corrupt-document', 'corrupt_document'],
  ['profile-state-revision-conflict', 'revision_conflict'],
  ['profile-state-writer-busy', 'busy'],
  ['ENOSPC', 'disk_full'],
  ['EDQUOT', 'disk_full'],
  ['SQLITE_FULL', 'disk_full'],
  ['EROFS', 'read_only']
])

/** Keyed by primary result code, the low byte of an extended one. */
const REASON_BY_SQLITE_CODE: ReadonlyMap<number, ProfileSaveStuckReason> = new Map([
  [5, 'busy'],
  [6, 'busy'],
  [8, 'read_only'],
  [11, 'sqlite_damaged'],
  [13, 'disk_full'],
  [26, 'sqlite_damaged']
])

let reportDay = -1
let reportsThisDay = 0

/** Reads typed codes only: message text may be large or hold user data. */
export function classifyProfileSaveStuckReason(error: unknown): ProfileSaveStuckReason {
  let current = error
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== 'object' || current === null) {
      break
    }
    const sqliteCode =
      'sqliteCode' in current && typeof current.sqliteCode === 'number'
        ? current.sqliteCode
        : sqliteErrcode(current)
    const reason =
      ('code' in current ? REASON_BY_CODE.get(current.code) : undefined) ??
      (sqliteCode === null ? undefined : REASON_BY_SQLITE_CODE.get(sqliteCode & 0xff))
    if (reason) {
      return reason
    }
    current = 'cause' in current ? current.cause : undefined
  }
  return 'write_failed'
}

/** Capped here because the backend applies no delivery rules; the day only moves forward, so a clock set back cannot refill it. */
function takeDailyReport(): boolean {
  const today = Math.floor(Date.now() / 86_400_000)
  if (today > reportDay) {
    reportDay = today
    reportsThisDay = 0
  }
  if (today < reportDay || reportsThisDay >= MAX_REPORTS_PER_UTC_DAY) {
    return false
  }
  reportsThisDay += 1
  return true
}

export function reportProfileSaveStuck(readReason: () => ProfileSaveStuckReason): void {
  try {
    const reason = readReason()
    if (takeDailyReport()) {
      track('profile_save_stuck', { reason })
    }
  } catch {
    // The caller must still see its own save error.
  }
}

export function noteProfileSaveFailure(
  runtime: Pick<StoreRuntimeState, 'admission' | 'changes'>,
  error: unknown
): void {
  // Not isClosed: maintenance still attempts a real save.
  if (
    !runtime.admission.writesFrozen &&
    !runtime.admission.quitFlushStarted &&
    runtime.changes.recordSaveFailure(performance.now(), PROFILE_STATE_WRITER_SLOW_WARNING_MS)
  ) {
    reportProfileSaveStuck(() => classifyProfileSaveStuckReason(error))
  }
}
