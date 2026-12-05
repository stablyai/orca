import { translate } from '@/i18n/i18n'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { useAppStore } from '@/store/index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { WorkspaceIdentity } from '../../../../shared/window-ownership/window-claims'
import type {
  ClaimRefusalCode,
  OwnershipMoveFailedNotice,
  OwnershipMovedNotice
} from '../../../../shared/window-ownership/window-ownership-contracts'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { resolveUnifiedTabLabel } from '../../../../shared/workspace-layout/tab-groups/tab-title-resolution'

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

/** The returned tab's strip name for one tab, "3 tabs" for several; null when a whole workspace moved. */
function resolveMovedTabsLabel(notice: OwnershipMovedNotice): string | null {
  const tabIds = notice.tabIds
  if (!tabIds || tabIds.length === 0) {
    return null
  }
  const state = useAppStore.getState()
  const workspace = resolveFirstReturnedWorkspace(notice)
  const tab =
    tabIds.length === 1 && workspace
      ? state.unifiedTabsByWorktree[workspace.workspaceKey]?.find((entry) => entry.id === tabIds[0])
      : undefined
  const label = tab
    ? resolveUnifiedTabLabel(tab, state.settings?.tabAutoGenerateTitle === true)
    : ''
  return (
    label ||
    translate('window.ownership.tabCount', '{{count}} tabs', {
      count: tabIds.length,
      defaultValue_one: '{{count}} tab'
    })
  )
}

export function resolveMovedItemLabel(notice: OwnershipMovedNotice): string {
  const tabsLabel = resolveMovedTabsLabel(notice)
  if (tabsLabel) {
    return tabsLabel
  }
  const state = useAppStore.getState()
  if (notice.closedItem?.kind === 'project') {
    const { repoId, hostId } = notice.closedItem
    const repo =
      state.repos.find((r) => r.id === repoId && getRepoExecutionHostId(r) === hostId) ??
      state.repos.find((r) => r.id === repoId)
    if (repo?.displayName) {
      return repo.displayName
    }
  }
  const firstIdentity = notice.workspaces[0]
  const workspaceKey =
    notice.closedItem?.kind === 'workspace'
      ? notice.closedItem.workspaceKey
      : firstIdentity
        ? getWorktreeIdFromHostIdentity(firstIdentity)
        : null
  const hostId =
    notice.closedItem?.kind === 'workspace'
      ? notice.closedItem.hostId
      : firstIdentity
        ? getExecutionHostIdFromWorktreeHostIdentity(firstIdentity)
        : null
  if (workspaceKey) {
    return resolveWorkspaceKeyLabel(workspaceKey, hostId)
  }
  return translate('window.ownership.workspaceFallback', 'Workspace')
}

export function resolveFirstReturnedWorkspace(notice: OwnershipMovedNotice): {
  workspaceKey: string
  hostId: ReturnType<typeof getExecutionHostIdFromWorktreeHostIdentity>
} | null {
  const firstIdentity = notice.workspaces[0]
  if (firstIdentity) {
    return {
      workspaceKey: getWorktreeIdFromHostIdentity(firstIdentity),
      hostId: getExecutionHostIdFromWorktreeHostIdentity(firstIdentity)
    }
  }
  if (notice.closedItem?.kind === 'workspace' || notice.closedItem?.kind === 'group') {
    return {
      workspaceKey: notice.closedItem.workspaceKey,
      hostId: notice.closedItem.hostId
    }
  }
  return null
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
    case 'workspace_archived':
    case 'group_unsupported':
    case 'folder_project_unsupported':
    case 'invalid_target':
    case 'target_failed':
    case 'commit_failed':
      return t('bots.windowMenu.failed', 'Could not open bot in a new window.')
  }
}
