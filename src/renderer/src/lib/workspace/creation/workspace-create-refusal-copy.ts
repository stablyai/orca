import { translate } from '@/i18n/i18n'

const CHECKED_OUT =
  /^Branch "(.+)" is already checked out at "(.+)"\. Open that workspace, or turn off Reuse branch to create a separate branch\.$/s
const NOT_FOUND_LOCALLY =
  /^Branch "(.+)" was not found locally\. Select its remote branch again, or turn off Reuse branch\.$/s
const REUSE_NAME_CONFLICT =
  /^Cannot reuse branch "(.+)" because its name conflicts with an existing branch\. Choose a different branch or turn off Reuse branch\.$/s
const BLOCKED_BY_BRANCH =
  /^Branch "(.+)" is blocked by existing (remote )?branch "(.+)"\. Pick a different branch name\.$/s
const STILL_DELETING =
  /^Orca is still deleting the workspace at (.+)\. Cleanup is pending; try again shortly\.$/s
const CLEANUP_FAILED =
  /^Cleanup failed for the workspace at (.+)\. Retry deleting it before reusing its path or branch\.$/s
const BASE_UNAVAILABLE = /^Base ref "(.+)" is not available\.$/s
const BASE_UNVERIFIED =
  /^Could not verify (?:base ref|local base branch) "(.+)"\.(?: Check your repository and try again\.)?$/s

/** The host's refusal to create a workspace, in the UI language; null for any other message.
 *  Electron IPC keeps only the English, so it is matched by its text. */
export function workspaceCreateRefusalText(message: string): string | null {
  const checkedOut = CHECKED_OUT.exec(message)
  if (checkedOut) {
    return translate(
      'workspace.createRefusal.checkedOut',
      'Branch "{{branch}}" is already checked out at "{{path}}". Open that workspace, or choose New branch.',
      { branch: checkedOut[1], path: checkedOut[2] }
    )
  }
  const notFound = NOT_FOUND_LOCALLY.exec(message)
  if (notFound) {
    return translate(
      'workspace.createRefusal.notFoundLocally',
      'Branch "{{branch}}" was not found locally. Select its remote branch again, or choose New branch.',
      { branch: notFound[1] }
    )
  }
  const reuseConflict = REUSE_NAME_CONFLICT.exec(message)
  if (reuseConflict) {
    return translate(
      'workspace.createRefusal.reuseNameConflict',
      'Branch "{{branch}}" can\'t be used because its name conflicts with an existing branch. Select a different branch, or choose New branch.',
      { branch: reuseConflict[1] }
    )
  }
  const blocked = BLOCKED_BY_BRANCH.exec(message)
  if (blocked) {
    const params = { branch: blocked[1], blocking: blocked[3] }
    return blocked[2]
      ? translate(
          'workspace.createRefusal.blockedByRemoteBranch',
          'Branch "{{branch}}" is blocked by existing remote branch "{{blocking}}". Pick a different branch name.',
          params
        )
      : translate(
          'workspace.createRefusal.blockedByBranch',
          'Branch "{{branch}}" is blocked by existing branch "{{blocking}}". Pick a different branch name.',
          params
        )
  }
  const stillDeleting = STILL_DELETING.exec(message)
  if (stillDeleting) {
    return translate(
      'workspace.createRefusal.stillDeleting',
      'Orca is still deleting the workspace at {{path}}. Cleanup is pending; try again shortly.',
      { path: stillDeleting[1] }
    )
  }
  const cleanupFailed = CLEANUP_FAILED.exec(message)
  if (cleanupFailed) {
    return translate(
      'workspace.createRefusal.cleanupFailed',
      'Cleanup failed for the workspace at {{path}}. Retry deleting it before reusing its path or branch.',
      { path: cleanupFailed[1] }
    )
  }
  const baseUnavailable = BASE_UNAVAILABLE.exec(message)
  if (baseUnavailable) {
    return translate(
      'workspace.createRefusal.baseUnavailable',
      'Base ref "{{base}}" is not available.',
      { base: baseUnavailable[1] }
    )
  }
  const baseUnverified = BASE_UNVERIFIED.exec(message)
  return baseUnverified
    ? translate(
        'workspace.createRefusal.baseUnverified',
        'Could not verify base ref "{{base}}". Check your repository and try again.',
        { base: baseUnverified[1] }
      )
    : null
}
