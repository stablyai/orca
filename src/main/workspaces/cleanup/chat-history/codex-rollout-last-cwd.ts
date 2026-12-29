import {
  checkStillIdleInGoneFolder,
  readLastRecordedCwd,
  type IdleInGoneFolderVerdict
} from './transcript-last-cwd'
import { isRecord } from '#shared/validation/record'

/** Codex nests the cwd in `payload`: `session_meta` holds the start folder, `turn_context` each turn's. */
function codexRecordCwd(line: Buffer): string | null {
  if (!line.includes('"cwd"')) {
    return null
  }
  try {
    const record: unknown = JSON.parse(line.toString('utf8'))
    if (
      !isRecord(record) ||
      (record.type !== 'session_meta' && record.type !== 'turn_context') ||
      !isRecord(record.payload)
    ) {
      return null
    }
    return typeof record.payload.cwd === 'string' ? record.payload.cwd : null
  } catch {
    return null
  }
}

export function checkCodexRolloutStillIdleInGoneFolder(
  filePath: string,
  folderKey: string,
  now: number
): Promise<IdleInGoneFolderVerdict> {
  return checkStillIdleInGoneFolder(filePath, folderKey, now, (path) =>
    readLastRecordedCwd(path, codexRecordCwd)
  )
}
