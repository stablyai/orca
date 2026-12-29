// Mirrors cursor-agent's project-directory name.
export function cursorWorkspaceSlug(absolutePath: string): string {
  return absolutePath.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}
