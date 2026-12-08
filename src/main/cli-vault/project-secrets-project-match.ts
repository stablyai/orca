import type { Project } from '../../shared/project/project-types'
import { normalizeMatchPath } from '../../shared/project/secrets/secret-scope-matching'

export function projectRootsOf(project: Project): string[] {
  return (project.members ?? [])
    .map((m) => (m.sourcePath?.trim() ? normalizeMatchPath(m.sourcePath) : ''))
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
    const normalizedCwd = normalizeMatchPath(cwd).toLowerCase()
    let best: { project: Project; len: number } | null = null
    for (const p of projects) {
      for (const root of projectRootsOf(p)) {
        const lowerRoot = root.toLowerCase()
        const prefix = lowerRoot.endsWith('/') ? lowerRoot : `${lowerRoot}/`
        if (
          (normalizedCwd === lowerRoot || normalizedCwd.startsWith(prefix)) &&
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
