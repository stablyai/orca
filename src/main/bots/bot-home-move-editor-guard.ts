import { relative, isAbsolute } from 'node:path'
import { physicalWorkspaceOf } from '../../shared/workspace/identity/person-workspace-key'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'

const holds = new Map<string, number>()
const retired = new Map<string, Set<string>>()
const message = 'This bot home is moving or moved. Reopen its files from Bot settings.'

export function acquireBotHomeEditorMoveHold(
  workspaceId: string,
  _homes: readonly string[] = []
): () => void {
  holds.set(workspaceId, (holds.get(workspaceId) ?? 0) + 1)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const remaining = (holds.get(workspaceId) ?? 1) - 1
    if (remaining) {
      holds.set(workspaceId, remaining)
    } else {
      holds.delete(workspaceId)
    }
  }
}

function inside(root: string, file: string): boolean {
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
  const paths = retired.get(workspaceId) ?? new Set<string>()
  paths.delete(to)
  for (const home of homes) {
    if (home !== to) {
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
  if (filePath && [...(retired.get(physical) ?? [])].some((root) => inside(root, filePath))) {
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
