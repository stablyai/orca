import {
  getRepoExecutionHostId,
  isRemoteExecutionHostId,
  isRepoOnCatalogHost,
  parseExecutionHostId
} from '../../shared/execution-host/execution-host'
import type { WakaTimeOpenProject } from '../../shared/wakatime/wakatime-types'
import type { WakaTimeServiceStore } from './wakatime-service'

function pathBasename(folderPath: string | null | undefined): string | undefined {
  if (!folderPath) {
    return undefined
  }
  const trimmed = folderPath.trim().replace(/[\\/]+$/g, '')
  if (!trimmed) {
    return undefined
  }
  const leaf = trimmed.split(/[\\/]/).findLast(Boolean)?.trim()
  return leaf || undefined
}

function isOwnedByRemoteHost(
  executionHostId: string | null | undefined,
  remoteOwnedHosts?: ReadonlySet<string>
): boolean {
  if (!remoteOwnedHosts || remoteOwnedHosts.size === 0 || !executionHostId) {
    return false
  }
  if (remoteOwnedHosts.has(executionHostId)) {
    return true
  }
  const parsed = parseExecutionHostId(executionHostId)
  return parsed?.kind === 'runtime' && remoteOwnedHosts.has(parsed.environmentId)
}

export function resolveSelectedRelayProjects(options: {
  names: readonly string[]
  store: WakaTimeServiceStore | null
  openProjectsBySource: ReadonlyMap<string, readonly WakaTimeOpenProject[]>
  remoteOwnedHosts?: ReadonlySet<string>
}): WakaTimeOpenProject[] {
  const { names, store, openProjectsBySource, remoteOwnedHosts } = options
  if (names.length === 0) {
    return []
  }
  const openProjects: WakaTimeOpenProject[] = []
  for (const list of openProjectsBySource.values()) {
    openProjects.push(...list)
  }
  const repos = store?.getRepos() ?? []
  const folders = store?.getFolderWorkspaces() ?? []
  const projects = store?.getProjects?.() ?? []
  const groups = store?.getProjectGroups?.() ?? []

  const resolveForLocality = (
    name: string,
    needle: string,
    localOnly: boolean
  ): WakaTimeOpenProject | null => {
    const matchesLocality = (isLocal: boolean, hostId?: string | null): boolean =>
      localOnly ? isLocal : !isLocal && !isOwnedByRemoteHost(hostId, remoteOwnedHosts)

    const openMatch = openProjects.find(
      (item) =>
        item.project.toLowerCase() === needle &&
        matchesLocality(!item.isRemote && !isRemoteExecutionHostId(item.hostId), item.hostId)
    )
    if (openMatch) {
      return { ...openMatch, project: name }
    }

    const repoMatch = repos.find((repo) => {
      const hostId = getRepoExecutionHostId(repo)
      return (
        matchesLocality(isRepoOnCatalogHost(repo), hostId) &&
        (repo.displayName.toLowerCase() === needle ||
          pathBasename(repo.path)?.toLowerCase() === needle)
      )
    })
    if (repoMatch) {
      return {
        project: name,
        projectFolder: repoMatch.path,
        isRemote: isRemoteExecutionHostId(getRepoExecutionHostId(repoMatch))
      }
    }

    const folderMatch = folders.find((folder) => {
      if (
        !matchesLocality(!isRemoteExecutionHostId(folder.executionHostId), folder.executionHostId)
      ) {
        return false
      }
      const owningProject = folder.projectId
        ? projects.find((item) => item.id === folder.projectId)
        : undefined
      const owningGroup = folder.projectGroupId
        ? groups.find((item) => item.id === folder.projectGroupId)
        : undefined
      return (
        owningProject?.displayName.toLowerCase() === needle ||
        folder.name.toLowerCase() === needle ||
        owningGroup?.name.toLowerCase() === needle ||
        pathBasename(folder.folderPath)?.toLowerCase() === needle
      )
    })
    if (folderMatch) {
      return {
        project: name,
        projectFolder: folderMatch.folderPath,
        isRemote: isRemoteExecutionHostId(folderMatch.executionHostId)
      }
    }

    const groupMatch = groups.find(
      (group) =>
        matchesLocality(!isRemoteExecutionHostId(group.executionHostId), group.executionHostId) &&
        (group.name.toLowerCase() === needle ||
          pathBasename(group.parentPath)?.toLowerCase() === needle)
    )
    if (groupMatch?.parentPath) {
      return {
        project: name,
        projectFolder: groupMatch.parentPath,
        isRemote: isRemoteExecutionHostId(groupMatch.executionHostId)
      }
    }
    return null
  }

  return names.map((name) => {
    const needle = name.toLowerCase()
    return (
      resolveForLocality(name, needle, true) ??
      resolveForLocality(name, needle, false) ?? {
        project: name,
        projectFolder: '',
        isRemote: false
      }
    )
  })
}
