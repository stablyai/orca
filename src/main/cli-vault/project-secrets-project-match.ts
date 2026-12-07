import type { Project } from '../../shared/project/project-types'

export function projectRootsOf(project: Project): string[] {
  return (project.members ?? [])
    .map((m) => m.sourcePath?.replace(/\\/g, '/').replace(/\/+$/, '') ?? '')
    .filter(Boolean)
}

export function resolveProjectForSecrets(
  projects: readonly Project[],
  projectId?: string,
  repoId?: string,
  cwd?: string
): Project | null {
  if (projectId) {
    return projects.find((p) => p.id === projectId) ?? null
  }
  if (repoId) {
    return (
      projects.find(
        (p) => p.id === `repo:${repoId}` || p.members?.some((m) => m.repoId === repoId)
      ) ?? null
    )
  }
  if (cwd?.trim()) {
    const normalizedCwd = cwd.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    let best: { project: Project; len: number } | null = null
    for (const p of projects) {
      for (const root of projectRootsOf(p)) {
        const lowerRoot = root.toLowerCase()
        if (
          (normalizedCwd === lowerRoot || normalizedCwd.startsWith(`${lowerRoot}/`)) &&
          (!best || lowerRoot.length > best.len)
        ) {
          best = { project: p, len: lowerRoot.length }
        }
      }
    }
    if (best) {
      return best.project
    }
  }
  return projects.length === 1 ? projects[0]! : null
}
