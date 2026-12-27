import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import type { ProjectExecutionRuntimeResolution } from '../../../shared/execution-host/project-execution-runtime'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Store } from '../../persistence/loading-store/store'
import { resolveLocalProjectRuntime } from './local-folder-runtime'

export type ProjectRuntimeLookupStore = {
  getProjects?: Store['getProjects']
  getSettings?: () => Partial<
    Pick<
      GlobalSettings,
      | 'localWindowsRuntimeDefault'
      | 'experimentalWslHosts'
      | 'agentCmdOverrides'
      | 'wslDriveLegacyGitRepoIds'
    >
  >
}

type ResolvableLookupStore = {
  getProjects: NonNullable<ProjectRuntimeLookupStore['getProjects']>
  getSettings: NonNullable<ProjectRuntimeLookupStore['getSettings']>
}

function canResolveProjects(store: ProjectRuntimeLookupStore): store is ResolvableLookupStore {
  return typeof store.getProjects === 'function' && typeof store.getSettings === 'function'
}

export type LocalProjectRuntimeLookup = {
  resolveForRepos: (
    repos: readonly Repo[]
  ) => ReadonlyMap<string, ProjectExecutionRuntimeResolution>
}

/** Index projects once lazily so per-repo scans in one batch resolve runtimes in O(R + P). */
export function createLocalProjectRuntimeLookup(
  store: ProjectRuntimeLookupStore
): LocalProjectRuntimeLookup {
  let firstProjectByRepoId: Map<string, Project> | undefined
  let settings: ReturnType<ResolvableLookupStore['getSettings']> | undefined
  const runtimeByProjectId = new Map<string, ProjectExecutionRuntimeResolution>()
  const resolvedByRepoId = new Map<string, ProjectExecutionRuntimeResolution>()
  const checkedRepoIds = new Set<string>()

  return {
    resolveForRepos(repos) {
      if (!canResolveProjects(store)) {
        return resolvedByRepoId
      }
      let hasUnresolvedLocalRepo = false
      for (const repo of repos) {
        if (
          getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
          !checkedRepoIds.has(repo.id)
        ) {
          hasUnresolvedLocalRepo = true
          break
        }
      }
      if (!hasUnresolvedLocalRepo) {
        return resolvedByRepoId
      }
      if (!firstProjectByRepoId) {
        firstProjectByRepoId = new Map()
        settings = store.getSettings()
        for (const project of store.getProjects()) {
          for (const repoId of project.sourceRepoIds) {
            if (!firstProjectByRepoId.has(repoId)) {
              firstProjectByRepoId.set(repoId, project)
            }
          }
        }
      }
      for (const repo of repos) {
        if (
          getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
          checkedRepoIds.has(repo.id)
        ) {
          continue
        }
        checkedRepoIds.add(repo.id)
        const project = firstProjectByRepoId.get(repo.id)
        if (!project) {
          continue
        }
        let runtime = runtimeByProjectId.get(project.id)
        if (!runtime) {
          runtime = resolveLocalProjectRuntime(store, project, settings)
          runtimeByProjectId.set(project.id, runtime)
        }
        resolvedByRepoId.set(repo.id, runtime)
      }
      return resolvedByRepoId
    }
  }
}
