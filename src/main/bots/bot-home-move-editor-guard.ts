import { relative, isAbsolute } from 'node:path'
import { physicalWorkspaceOf } from '../../shared/workspace/identity/person-workspace-key'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'

const holds = new Map<string, number>()
const heldPaths = new Map<symbol, readonly string[]>()
// Vacant homes block every workspace. After reuse only former owners
// must still reject their own delayed opens and snapshots.
const vacantHomes = new Set<string>()
const retired = new Map<string, Set<string>>()
const message = 'This bot home is moving or moved. Reopen its files from Bot settings.'

export function acquireBotHomeEditorMoveHold(
  workspaceId: string,
  homes: readonly string[] = []
): () => void {
  workspaceId = physicalWorkspaceOf(workspaceId)
  const token = Symbol()
  heldPaths.set(token, homes)
  holds.set(workspaceId, (holds.get(workspaceId) ?? 0) + 1)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    heldPaths.delete(token)
    const remaining = (holds.get(workspaceId) ?? 1) - 1
    if (remaining) {
      holds.set(workspaceId, remaining)
    } else {
      holds.delete(workspaceId)
    }
  }
}

export function botHomeContainsEditorPath(root: string, file: string): boolean {
  const path = relative(root, file)
  return (
    path === '' ||
    (!isAbsolute(path) && path !== '..' && !path.startsWith('../') && !path.startsWith('..\\'))
  )
}

export function retireBotHomeEditorPaths(
  workspaceId: string,
  homes: readonly string[],
  to: string
): void {
  workspaceId = physicalWorkspaceOf(workspaceId)
  const paths = retired.get(workspaceId) ?? new Set<string>()
  vacantHomes.delete(to)
  paths.delete(to)
  for (const home of homes) {
    if (home !== to) {
      vacantHomes.add(home)
      paths.add(home)
    }
  }
  retired.set(workspaceId, paths)
}

export function assertBotHomeEditorAdmission(workspaceId: string, filePath?: string): void {
  const physical = physicalWorkspaceOf(workspaceId)
  if (holds.has(physical)) {
    throw new Error(message)
  }
  if (
    filePath &&
    [...heldPaths.values(), vacantHomes, retired.get(physical) ?? []].some((roots) =>
      [...roots].some((root) => botHomeContainsEditorPath(root, filePath))
    )
  ) {
    throw new Error(message)
  }
}

export function assertBotHomeEditorSnapshot(session: WorkspaceSessionState): void {
  for (const [workspace, files] of Object.entries(session.openFilesByWorktree ?? {})) {
    for (const file of files ?? []) {
      assertBotHomeEditorAdmission(workspace, file.filePath)
    }
  }
}
