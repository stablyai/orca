import { translate } from '@/i18n/i18n'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { useAppStore } from '@/store/index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceIdentity } from '../../../../shared/window-ownership/window-claims'
import type {
  ClaimRefusalCode,
  OwnershipMoveFailedNotice
} from '../../../../shared/window-ownership/window-ownership-contracts'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

function resolveWorkspaceKeyLabel(
  workspaceKey: string,
  hostId: ExecutionHostId | null | undefined
): string {
  const state = useAppStore.getState()
  const parsed = parseWorkspaceKey(workspaceKey)
  if (parsed?.type === 'folder') {
    const folder = selectFolderWorkspaces(state).find(
      (item) => item.id === parsed.folderWorkspaceId
    )
    if (folder?.name) {
      return folder.name
    }
  }
  const worktree = findKnownWorktreeById(state, workspaceKey, hostId ?? undefined)
  const label = worktree ? resolveWorktreeDisplayName(worktree) : ''
  return label || workspaceKey
}

export function resolveWorkspaceIdentityLabel(workspaceIdentity: WorkspaceIdentity): string {
  return resolveWorkspaceKeyLabel(
    getWorktreeIdFromHostIdentity(workspaceIdentity),
    getExecutionHostIdFromWorktreeHostIdentity(workspaceIdentity)
  )
}

export function moveFailedMessage(notice: OwnershipMoveFailedNotice): string {
  if (notice.reason === 'no_active_workspace') {
    return translate(
      'window.ownership.moveFailedNoActiveWorkspace',
      'Select a workspace before moving it to a new window'
    )
  }
  if (notice.reason === 'workspace_archived') {
    return translate(
      'window.ownership.moveFailedArchived',
      'Archived workspaces cannot be opened in a new window'
    )
  }
  if (notice.reason === 'unsaved_browser_page') {
    return translate(
      'window.ownership.moveFailedUnsavedBrowserPage',
      'This window has unsaved browser changes'
    )
  }
  if (notice.reason === 'other_window_unsaved_browser_page') {
    return translate(
      'window.ownership.moveFailedOtherWindowUnsavedBrowserPage',
      'Another window has unsaved browser changes'
    )
  }
  return translate('window.ownership.moveFailedTitle', 'Could not move workspace to window')
}

export function formatBotClaimRefusal(
  code: ClaimRefusalCode,
  t: (key: string, defaultValue: string) => string = translate
): string {
  switch (code) {
    case 'busy':
      return t('bots.windowMenu.busy', 'Bot is already moving between windows.')
    case 'item_not_found':
      return t('bots.windowMenu.notFound', 'Bot is no longer available.')
    case 'host_outdated':
    case 'workspace_archived':
    case 'group_unsupported':
    case 'folder_project_unsupported':
    case 'invalid_target':
    case 'target_failed':
    case 'commit_failed':
      return t('bots.windowMenu.failed', 'Could not open bot in a new window.')
  }
}
