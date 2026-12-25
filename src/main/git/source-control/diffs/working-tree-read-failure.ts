import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import type { GitBlobReadResult } from './git-blob-read'

/** ENOTDIR and ELOOP mean a file or looping link replaced a parent folder, which Git also reports as deleted. */
const MISSING_FILE_CODES = new Set(['ENOENT', 'ENOTDIR', 'ELOOP'])

/** Any other error leaves presence unknown, so it is a failed read rather than a deletion. */
export function workingTreeReadFailure(error: unknown): GitBlobReadResult {
  return MISSING_FILE_CODES.has(errnoCodeOrUnknown(error))
    ? { content: '', isBinary: false, exists: false }
    : { content: '', isBinary: false, exists: true, failed: true }
}
