import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'

// The record as last read or written; empty until the startup load or the first listing.
let known: readonly WslMovedProject[] = []
let recordReadable = false

export function rememberWslMovedChatRecord(projects: readonly WslMovedProject[]): void {
  known = projects
  recordReadable = true
}

export function markWslMovedChatRecordUnreadable(): void {
  recordReadable = false
}

export function isWslMovedChatRecordReadable(): boolean {
  return recordReadable
}

export function knownWslMovedProjects(): readonly WslMovedProject[] {
  return known
}

export function knownWslMovedProject(
  ref: { repoId: string } | { folderWorkspaceId: string }
): WslMovedProject | undefined {
  const kind = 'repoId' in ref ? 'repo' : 'folder'
  const id = 'repoId' in ref ? ref.repoId : ref.folderWorkspaceId
  return known.find((entry) => entry.kind === kind && entry.id === id)
}
