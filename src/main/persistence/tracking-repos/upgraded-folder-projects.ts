import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import {
  getProjectIdentityKey,
  isRepoKeyedProjectId
} from '../../../shared/project/host-setup/project-host-setup-projection'
import type { ProjectHostSetup } from '../../../shared/project/project-types'
import { isGitRepoKind } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'

type Catalog = Pick<PersistedState, 'projects' | 'projectHostSetups' | 'bots' | 'botsNewerAgents'>

function localCheckout(repo: Repo): boolean {
  return (
    isGitRepoKind(repo) &&
    !repo.linkedFolderProjectId &&
    !repo.orcadRetained &&
    isRepoOnCatalogHost(repo) &&
    Number.isFinite(repo.addedAt) &&
    repo.addedAt > 0
  )
}

// Folder imports retain their original project ID when Git discovery would merge a second clone.
export function preserveUpgradedFolderProjects(state: Catalog, repos: readonly Repo[]): boolean {
  const candidates = repos.filter(
    (r) => r.folderUpgradeGitRootPath === r.path && !!r.path && localCheckout(r)
  )
  if (!candidates.length) {
    return false
  }

  const byId = new Map<string, Repo>()
  const duplicates = new Set<string>()
  const claimed = new Set<string>()
  for (const repo of repos) {
    if (byId.has(repo.id)) {
      duplicates.add(repo.id)
    }
    byId.set(repo.id, repo)
    if (repo.linkedFolderProjectId) {
      claimed.add(repo.linkedFolderProjectId)
    }
  }
  const setups = new Map<string, ProjectHostSetup>()
  for (const setup of state.projectHostSetups ?? []) {
    if (setup.hostId === LOCAL_EXECUTION_HOST_ID && setup.repoId && setup.id === setup.repoId) {
      setups.set(setup.repoId, setup)
      if (setup.projectId === `repo:${setup.repoId}`) {
        continue
      }
    }
    if (isRepoKeyedProjectId(setup.projectId)) {
      claimed.add(setup.projectId)
    }
  }
  const projects = new Map((state.projects ?? []).map((p) => [p.id, p]))
  const bound = new Set(
    [...(state.bots ?? []), ...(state.botsNewerAgents ?? [])].map((b) => b.projectId)
  )
  let changed = false
  for (const repo of candidates) {
    const sharedId = getProjectIdentityKey(repo)
    const original = projects.get(sharedId)
    if (!original || isRepoKeyedProjectId(sharedId) || original.isStandalone) {
      continue
    }
    const first = byId.get(original.sourceRepoIds[0])
    if (
      !first ||
      first === repo ||
      first.path === repo.path ||
      !localCheckout(first) ||
      first.addedAt >= repo.addedAt ||
      duplicates.has(first.id) ||
      duplicates.has(repo.id) ||
      getProjectIdentityKey(first) !== sharedId ||
      !repo.gitRemoteIdentity?.canonicalKey ||
      first.gitRemoteIdentity?.canonicalKey !== repo.gitRemoteIdentity.canonicalKey
    ) {
      continue
    }
    const primarySetup = setups.get(first.id)
    if (
      primarySetup?.projectId !== sharedId ||
      primarySetup.path !== first.path ||
      primarySetup.setupState !== 'ready'
    ) {
      continue
    }
    const ownId = `repo:${repo.id}`
    const setup = setups.get(repo.id)
    if (
      claimed.has(ownId) ||
      !setup ||
      setup.path !== repo.path ||
      setup.setupState !== 'ready' ||
      (setup.projectId !== sharedId && setup.projectId !== ownId)
    ) {
      continue
    }
    const own = projects.get(ownId)
    if (
      own
        ? own.isStandalone || own.sourceRepoIds.length !== 1 || own.sourceRepoIds[0] !== repo.id
        : bound.has(ownId)
    ) {
      continue
    }
    // Existing multi-repo projects may have shared settings or permissions that must stay together.
    if (
      setup.projectId === sharedId &&
      (original.members?.length || original.config || original.cloudTarget)
    ) {
      continue
    }
    repo.linkedFolderProjectId = ownId
    changed = true
  }
  return changed
}
