import { FOLDER_PROJECT_STATUS_READ_ERROR } from '../../../../src/shared/git/status/folder-project-status-read-error'
import type { MobileGitStatusHostPayload } from '../git/git-status-reply-schema'

/** The host's status failure worth showing; a folder project, with no branch, commit or rows, is not one. */
export function mobileStatusReadError(
  status: MobileGitStatusHostPayload | null
): string | undefined {
  const folderProject =
    status?.readError === FOLDER_PROJECT_STATUS_READ_ERROR &&
    !status.branch &&
    !status.head &&
    status.entries.length === 0
  return folderProject ? undefined : status?.readError
}
