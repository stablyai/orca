import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { WslTranscriptFsError } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-error'

/** A missing file or folder is absence, not a refusal; WSL gate errors are always refusals. */
export function isMissingTranscriptPathError(error: unknown): boolean {
  if (error instanceof WslTranscriptFsError) {
    return false
  }
  const code = errnoCodeOrUnknown(error)
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** A child bucket this user cannot read (e.g. left by `sudo`) cannot hold a transcript they can resume. */
export function isAbsentForUserError(error: unknown): boolean {
  return isMissingTranscriptPathError(error) || isTranscriptAccessDenied(error)
}

export function isTranscriptAccessDenied(error: unknown): boolean {
  if (error instanceof WslTranscriptFsError) {
    return false
  }
  const code = errnoCodeOrUnknown(error)
  return code === 'EACCES' || code === 'EPERM'
}
