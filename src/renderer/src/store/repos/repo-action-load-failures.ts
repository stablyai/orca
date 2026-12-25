import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { notifyProjectMoveFailed } from '../project-groups/project-move-failure-toast'
import { ERROR_TOAST_DURATION, type RepoSlice } from './repo-state'

// What each deferred repo action reports when its chunk cannot load: the result and toast its
// loaded body gives any other failure, so callers never see a rejection.

// The browser's reason names an internal script file, so it only goes to the console.
const nextStep = (): string =>
  translate('auto.store.slices.repos.actionNotLoaded', 'Try again. If that fails, restart Orca.')

function toastActionFailure(title: string): void {
  toast.error(title, { description: nextStep(), duration: ERROR_TOAST_DURATION })
}

export function toastProjectRemovalFailure(): void {
  toastActionFailure(
    translate('auto.store.slices.repos.removeProjectFailed', 'Failed to remove project')
  )
}

export function projectNotAdded(error: unknown): null {
  console.error('Failed to add project:', error)
  toastActionFailure(translate('auto.store.slices.repos.c6e022ddfc', 'Failed to add project'))
  return null
}

export function folderNotAdded(error: unknown): null {
  console.error('Failed to add folder:', error)
  toastActionFailure(translate('auto.store.slices.repos.b7e14472ae', 'Failed to add folder'))
  return null
}

export function hostSetupNotUpdated(
  error: unknown,
  [args]: Parameters<RepoSlice['updateProjectHostSetup']>
): null {
  // Folder-link pinning shows its own failure, so its caller needs the rejection.
  if (args.updates.pinFolderProjectId) {
    throw error
  }
  return projectNotAdded(error)
}

export function hostSetupNotDeleted(error: unknown): null {
  console.error('Failed to delete project host setup:', error)
  toastProjectRemovalFailure()
  return null
}

export function repoNotUpdated(error: unknown): false {
  console.error('Failed to update repo:', error)
  return false
}

export function projectNotUpdated(error: unknown): false {
  console.error('Failed to update project:', error)
  return false
}

export function projectGroupNotCreated(error: unknown): null {
  console.error('Failed to create project group:', error)
  return null
}

export function projectGroupNotDeleted(error: unknown): false {
  console.error('Failed to delete project group:', error)
  return false
}

export function projectGroupAndProjectsNotDeleted(
  error: unknown,
  [groupId]: Parameters<RepoSlice['deleteProjectGroupWithContainedProjects']>
): Awaited<ReturnType<RepoSlice['deleteProjectGroupWithContainedProjects']>> {
  console.error('Failed to delete project group:', error)
  return {
    status: 'group-delete-failed',
    groupId,
    requestedProjectIds: [],
    removedProjectIds: [],
    failedProjectRemovals: []
  }
}

export function projectNotMoved(
  error: unknown,
  [, , , options]: Parameters<RepoSlice['moveProjectToGroup']>
): false {
  console.error('Failed to move repo to group:', error)
  if (options?.errorFeedback !== 'silent') {
    notifyProjectMoveFailed(nextStep())
  }
  return false
}
