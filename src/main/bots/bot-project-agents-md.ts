import path from 'node:path'
import { shouldPreTrustAgentWorkspace } from '../../shared/agent-launch/permissions/agent-workspace-trust-decision'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import type { Project } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import type { BotSessionStore } from './bot-project-session-context'

// The primary local repo alone can hide a second member, an unavailable checkout or a host collision.
export function canDiscoverAgentsMd(
  project: Project,
  localRepos: Repo[],
  store: BotSessionStore
): boolean {
  const [repo] = localRepos
  if (
    localRepos.length !== 1 ||
    !repo ||
    !store.getProjectHostSetups ||
    project.kind === 'folder' ||
    repo.kind === 'folder' ||
    !isRepoOnCatalogHost(repo) ||
    !path.isAbsolute(repo.path) ||
    !shouldPreTrustAgentWorkspace(
      store.getSettings?.()?.agentWorkspaceTrustEnabled,
      repo.agentWorkspaceTrust
    ) ||
    store.getProjects?.().filter((entry) => entry.id === project.id).length !== 1 ||
    store.getRepos().filter((row) => row.id === repo.id).length !== 1 ||
    project.sourceRepoIds?.some((id) => id !== repo.id)
  ) {
    return false
  }
  const members = project.members ?? []
  if (
    members.length > 1 ||
    members.some(
      (member) =>
        member.kind !== 'git' ||
        member.repoId !== repo.id ||
        (member.sourceHostId && member.sourceHostId !== LOCAL_EXECUTION_HOST_ID) ||
        (member.sourcePath && member.sourcePath !== repo.path)
    )
  ) {
    return false
  }
  return store
    .getProjectHostSetups()
    .every(
      (setup) =>
        setup.projectId !== project.id ||
        (setup.repoId === repo.id &&
          setup.hostId === LOCAL_EXECUTION_HOST_ID &&
          isRepoOnCatalogHost(setup) &&
          !setup.runtimeOwnerEnvironmentId &&
          setup.kind !== 'folder' &&
          setup.setupState === 'ready' &&
          setup.path === repo.path)
    )
}
