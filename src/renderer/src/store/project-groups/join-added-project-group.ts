import type { Repo } from '#shared/repository/repo-types'
import type { AppStoreGet } from '../types'

/** Moves a project added from a group's header into that group; one already in a group stays there. */
export async function joinAddedProjectToGroup(
  get: AppStoreGet,
  repo: Repo,
  projectGroupId: string | undefined
): Promise<void> {
  if (projectGroupId && !repo.projectGroupId) {
    await get().moveProjectToGroup(repo, projectGroupId)
  }
}
