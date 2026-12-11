// Where a secret asked for in one Cloud workspace can be saved, when that workspace was made from a
// linked Cloud project: the project (shared), you, or just this workspace (thread). The control plane
// decides: it answers the workspace's variables only for the caller's own unshared workspace of the
// project, so a workspace made before the link (no project on its record) gets today's scopes.
import type { OrcaCloudWorkspaceTarget } from '../../../shared/hosted-sandbox/cloud-project-api'
import { orcaCloudProjectIdOf } from '../../../shared/project/cloud/project-cloud-link'
import { projectMatchesRepo } from '../../../shared/project/project-repo-match'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import type { CloudProjectClient } from './cloud-project-client'
import type { CloudProjectStore } from './cloud-project-service'

export function createCloudProjectWorkspaceTarget(deps: {
  client: () => CloudProjectClient
  store: Pick<CloudProjectStore, 'getProjects'>
  /** The Orca Cloud sandbox (sbx_…) behind a runtime environment, or null when it isn't one. */
  sandboxIdFor: (runtimeEnvironmentId: string) => string | null
  isNotFound: (error: unknown) => boolean
}) {
  /** The one linked project that owns the worktree's repo; none when zero or several do, as for
   *  the workspace's create (cloud-project-create-link.ts), so values never go to another project. */
  function linkedProjectFor(worktreeId: string): { projectId: string; cloudId: string } | null {
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    const owners = deps.store
      .getProjects()
      .filter(
        (project) =>
          projectMatchesRepo(project, repoId) ||
          (project.members ?? []).some((member) => member.repoId === repoId)
      )
    const cloudId = owners.length === 1 ? orcaCloudProjectIdOf(owners[0]) : null
    return cloudId && owners[0] ? { projectId: owners[0].id, cloudId } : null
  }

  async function workspaceTarget(
    runtimeEnvironmentId: string,
    worktreeId: string
  ): Promise<OrcaCloudWorkspaceTarget | null> {
    const sandboxId = deps.sandboxIdFor(runtimeEnvironmentId)
    const linked = linkedProjectFor(worktreeId)
    if (!sandboxId || !linked) {
      return null
    }
    try {
      const view = await deps.client().variables(linked.cloudId, { sandboxId })
      return {
        projectId: linked.projectId,
        sandboxId,
        canWrite: {
          project: view.canWrite.project,
          personal: view.canWrite.personal,
          thread: view.canWrite.thread
        }
      }
    } catch (error) {
      // Not this project's workspace, or not the caller's: the card keeps today's scopes.
      if (deps.isNotFound(error)) {
        return null
      }
      throw error
    }
  }

  return { workspaceTarget }
}
