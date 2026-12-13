import { readNodeFileWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { MAX_LEGACY_IMPORT_RETAINED_BYTES } from './journal-transcript-import-limits'

/** Jcode saves a session as one JSON snapshot; adoption only needs the folder it names. */
export async function readAdoptedJcodeFolder(
  filePath: string,
  signal?: AbortSignal
): Promise<string | null> {
  const { buffer } = await readNodeFileWithinLimit(filePath, MAX_LEGACY_IMPORT_RETAINED_BYTES, {
    regularFileOnly: true,
    ...(signal ? { signal } : {})
  })
  let record: unknown
  try {
    record = JSON.parse(buffer.toString('utf8'))
  } catch {
    return null
  }
  const workingDir = asRecord(record)?.working_dir
  return typeof workingDir === 'string' ? workingDir : null
}
