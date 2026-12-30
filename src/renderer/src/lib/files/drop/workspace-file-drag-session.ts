import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

export const WORKSPACE_FILE_PATH_MIME = 'text/x-orca-file-path'
export const WORKSPACE_FILE_PATHS_MIME = 'text/x-orca-file-paths'
export const WORKSPACE_FILE_DRAG_TOKEN_MIME = 'application/x-orca-workspace-file-drag-token'

// Per-drag in-memory token prevents untrusted webviews or external browsers from forging
// internal workspace-file MIME payloads across Chromium's custom-data drag clipboard.
let activeWorkspaceFileDragToken: string | null = null
let dragLifecycleCleanupRegistered = false

function clearWorkspaceFileDragToken(expected?: string): void {
  if (expected === undefined || activeWorkspaceFileDragToken === expected) {
    activeWorkspaceFileDragToken = null
  }
}

function ensureDragLifecycleCleanupRegistered(): void {
  if (dragLifecycleCleanupRegistered || typeof window === 'undefined') {
    return
  }
  dragLifecycleCleanupRegistered = true
  window.addEventListener('dragend', () => clearWorkspaceFileDragToken(), true)
  // Fallback when a virtualized source row unmounts before dragend fires; capture phase
  // ensures handlers calling stopPropagation() cannot suppress post-drop token cleanup.
  window.addEventListener(
    'drop',
    () => {
      const token = activeWorkspaceFileDragToken
      if (token !== null) {
        setTimeout(() => clearWorkspaceFileDragToken(token), 0)
      }
    },
    true
  )
}

export function issueWorkspaceFileDragToken(): string {
  ensureDragLifecycleCleanupRegistered()
  const token = createNonSecureContextUuid()
  activeWorkspaceFileDragToken = token
  return token
}

export function getOrIssueWorkspaceFileDragToken(): string {
  return activeWorkspaceFileDragToken ?? issueWorkspaceFileDragToken()
}

export function hasActiveWorkspaceFileDragToken(): boolean {
  return activeWorkspaceFileDragToken !== null
}

export function matchesActiveWorkspaceFileDragToken(token: unknown): boolean {
  return (
    activeWorkspaceFileDragToken !== null &&
    typeof token === 'string' &&
    token === activeWorkspaceFileDragToken
  )
}

export function hasValidWorkspaceFileDragToken(
  dataTransfer: Pick<DataTransfer, 'getData'>
): boolean {
  return matchesActiveWorkspaceFileDragToken(dataTransfer.getData(WORKSPACE_FILE_DRAG_TOKEN_MIME))
}

export function encodeWorkspaceFilePaths(paths: readonly string[]): string {
  return paths.length === 1 ? paths[0] : JSON.stringify(paths)
}

/** Write internal workspace file paths and stamp a fresh per-drag session token. */
export function writeWorkspaceFileDragPaths(
  dataTransfer: Pick<DataTransfer, 'setData'>,
  paths: readonly string[],
  leadPath: string = paths[0]
): void {
  if (paths.length === 0) {
    return
  }
  const token = issueWorkspaceFileDragToken()
  dataTransfer.setData(WORKSPACE_FILE_DRAG_TOKEN_MIME, token)
  dataTransfer.setData(WORKSPACE_FILE_PATH_MIME, leadPath)
  if (paths.length > 1) {
    dataTransfer.setData(WORKSPACE_FILE_PATHS_MIME, encodeWorkspaceFilePaths(paths))
  }
}

export function clearActiveWorkspaceFileDragForTest(): void {
  activeWorkspaceFileDragToken = null
}
