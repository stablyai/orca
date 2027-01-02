import type { ResourcePtyGroup } from './resource-pty-view-model'

/** Give same-named workspaces distinct labels: project, then path, then id. */
export function qualifyDuplicateWorkspaceNames(groups: readonly ResourcePtyGroup[]): void {
  const nameCounts = new Map<string, number>()
  const projectNameCounts = new Map<string, number>()
  for (const group of groups) {
    if (group.name) {
      nameCounts.set(group.name, (nameCounts.get(group.name) ?? 0) + 1)
      const projectName = workspaceProjectName(group)
      if (projectName) {
        projectNameCounts.set(projectName, (projectNameCounts.get(projectName) ?? 0) + 1)
      }
    }
  }
  // Reserve unique names first so a qualified label can't land on another workspace's name.
  const taken = new Set(
    groups.flatMap((group) => (group.name && nameCounts.get(group.name) === 1 ? [group.name] : []))
  )
  for (const group of groups) {
    if (group.name && (nameCounts.get(group.name) ?? 0) > 1) {
      const projectName = workspaceProjectName(group)
      const path = group.rows[0]?.workspacePath
      const candidates = [
        projectName && projectNameCounts.get(projectName) === 1 ? projectName : null,
        path ? `${group.name} · ${path}` : null,
        `${group.name} · ${group.rows[0]?.workspaceId ?? group.key}`
      ]
      group.name = candidates.find((name) => name && !taken.has(name)) ?? group.key
      taken.add(group.name)
    }
  }
}

function workspaceProjectName(group: ResourcePtyGroup): string | null {
  const project = group.rows[0]?.project
  return project ? `${group.name} · ${project}` : null
}
