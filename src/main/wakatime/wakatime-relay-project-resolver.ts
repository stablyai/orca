import { isRemoteExecutionHostId } from '../../shared/execution-host/execution-host'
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

export function resolveSelectedRelayProjects(options: {
  names: readonly string[]
  store: WakaTimeServiceStore | null
  openProjectsBySource: ReadonlyMap<string, readonly WakaTimeOpenProject[]>
}): WakaTimeOpenProject[] {
  const { names, store, openProjectsBySource } = options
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

  return names.map((name) => {
    const needle = name.toLowerCase()
    const openMatch = openProjects.find((item) => item.project.toLowerCase() === needle)
    if (openMatch) {
      return { ...openMatch, project: name }
    }
    const repoMatch = repos.find(
      (repo) =>
        repo.displayName.toLowerCase() === needle ||
        pathBasename(repo.path)?.toLowerCase() === needle
    )
    if (repoMatch) {
      return {
        project: name,
        projectFolder: repoMatch.path,
        isRemote: Boolean(
          repoMatch.executionHostId && isRemoteExecutionHostId(repoMatch.executionHostId)
        )
      }
    }
    const folderMatch = folders.find((folder) => {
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
        isRemote: Boolean(
          folderMatch.executionHostId && isRemoteExecutionHostId(folderMatch.executionHostId)
        )
      }
    }
    const groupMatch = groups.find(
      (group) =>
        group.name.toLowerCase() === needle ||
        pathBasename(group.parentPath)?.toLowerCase() === needle
    )
    if (groupMatch?.parentPath) {
      return {
        project: name,
        projectFolder: groupMatch.parentPath,
        isRemote: Boolean(
          groupMatch.executionHostId && isRemoteExecutionHostId(groupMatch.executionHostId)
        )
      }
    }
    return {
      project: name,
      projectFolder: '',
      isRemote: false
    }
  })
}
