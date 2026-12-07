import type { Project } from '../../../../../../shared/project/project-types'

export function lastPathSegment(folderPath: string): string {
  const parts = folderPath.replace(/\\/g, '/').split('/')
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (parts[i]) {
      return parts[i]!
    }
  }
  return ''
}

export function matchFolderToProject(
  folderPath: string,
  projects: readonly Project[]
): { projectId: string; relativeFolder: string } | null {
  const normalized = folderPath.replace(/\\/g, '/').replace(/\/+$/, '')
  const lower = normalized.toLowerCase()
  for (const project of projects) {
    for (const member of project.members ?? []) {
      const src = member.sourcePath?.replace(/\\/g, '/').replace(/\/+$/, '')
      if (!src) {
        continue
      }
      const srcLower = src.toLowerCase()
      if (lower === srcLower || lower.startsWith(`${srcLower}/`)) {
        const memberRel = (member.relativePath || member.displayName || '').trim()
        const tail = normalized.slice(src.length).replace(/^\/+/, '')
        // For a single-member folder project (e.g. acme-repos/), use the relative subfolder
        // directly (acme-backend) rather than duplicating the project root name.
        const isRootContainer = member.kind === 'folder' || (project.members?.length ?? 0) === 1
        const combined =
          tail && isRootContainer ? tail : [memberRel, tail].filter(Boolean).join('/')
        return { projectId: project.id, relativeFolder: combined || memberRel || normalized }
      }
    }
  }
  const baseName = lastPathSegment(normalized)
  if (baseName) {
    for (const project of projects) {
      for (const member of project.members ?? []) {
        const rel = (member.relativePath || member.displayName || '').trim()
        if (rel && rel.toLowerCase() === baseName.toLowerCase()) {
          return { projectId: project.id, relativeFolder: rel }
        }
      }
    }
  }
  return null
}
