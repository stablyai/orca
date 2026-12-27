import { toast } from 'sonner'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { normalizeExternalTerminalMode } from '#shared/terminal/external-terminal-settings'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
import { getIndexedWorktreeMap } from '../../../slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'
import type { AppState } from '../../../types'
import { worktreeUsesRemoteConnection } from './terminal-workspace-routing'

export function resolveLocalWorkspacePath(
  state: Pick<AppState, 'folderWorkspaces' | 'projectGroups' | 'repos' | 'worktreesByRepo'>,
  worktreeId: string
): string | null {
  if (
    worktreeId === FLOATING_TERMINAL_WORKTREE_ID ||
    worktreeUsesRemoteConnection(state, worktreeId)
  ) {
    return null
  }
  const parsed = parseWorkspaceKey(worktreeId)
  if (parsed?.type === 'folder') {
    const folder = selectFolderWorkspaces(state).find(
      (workspace) => workspace.id === parsed.folderWorkspaceId
    )
    const folderPath = folder?.folderPath
    return folderPath && folderPath.trim().length > 0 ? folderPath : null
  }
  const worktree = getIndexedWorktreeMap(selectWorktreesByRepo(state)).get(worktreeId)
  const worktreePath = worktree?.path
  return worktreePath && worktreePath.trim().length > 0 ? worktreePath : null
}

/**
 * Attempts to launch the configured external terminal app for a local workspace.
 * Returns true if launched so the caller skips creating a built-in pane; returns false to fall back.
 */
export async function tryOpenExternalTerminalForWorkspace(
  state: Pick<
    AppState,
    'folderWorkspaces' | 'projectGroups' | 'repos' | 'settings' | 'worktreesByRepo'
  >,
  worktreeId: string
): Promise<boolean> {
  if (isWebClientLocation()) {
    return false
  }
  if (normalizeExternalTerminalMode(state.settings?.externalTerminalMode) !== 'external') {
    return false
  }
  const command = state.settings?.externalTerminalCommand?.trim() ?? ''
  if (!command) {
    return false
  }
  const openInExternalTerminal = window.api?.shell?.openInExternalTerminal
  if (!openInExternalTerminal) {
    return false
  }
  const localPath = resolveLocalWorkspacePath(state, worktreeId)
  if (!localPath) {
    return false
  }
  try {
    const result = await openInExternalTerminal({ path: localPath, ownerHostId: 'local' })
    if (result.ok) {
      return true
    }
  } catch {
    // Fall through to error toast and built-in fallback.
  }
  toast.error(
    translate(
      'settings.terminal.externalApp.launchFailedFallback',
      'Could not open the external terminal app. Opening a built-in terminal instead.'
    )
  )
  return false
}
