import type { Project } from '#shared/project/project-types'
import { structuralValuesEqual } from '#shared/collections/structural-value-equality'

/** The project's repos when its new runtime lists worktrees with another Git, so the list must be read again. */
export function reposReadByOtherGit(
  before: Project['localWindowsRuntimePreference'],
  updated: Project
): readonly string[] {
  return process.platform === 'win32' &&
    !structuralValuesEqual(before, updated.localWindowsRuntimePreference)
    ? updated.sourceRepoIds
    : []
}
