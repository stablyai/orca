import { toast } from 'sonner'
import { TRAILING_ACTIONS_CLASS_NAMES } from '@/components/ui/sonner'
import { translate } from '@/i18n/i18n'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-client'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { useAppStore } from '@/store/index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { OwnershipMovedNotice } from '../../../../shared/window-ownership/window-ownership-contracts'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

function resolveMovedItemLabel(notice: OwnershipMovedNotice): string {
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
    if (label) {
      return label
    }
    return workspaceKey
  }
  return translate('window.ownership.workspaceFallback', 'Workspace')
}

function resolveFirstReturnedWorkspace(notice: OwnershipMovedNotice): {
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
  if (notice.closedItem?.kind === 'workspace') {
    return {
      workspaceKey: notice.closedItem.workspaceKey,
      hostId: notice.closedItem.hostId
    }
  }
  return null
}

/** Show a return toast with Show and Reopen in the window receiving a closed or moved-back window's items. */
export function registerWindowOwnershipMovedToast(unsubs: (() => void)[]): void {
  const ownership = window.api.ownership
  if (!ownership?.onMoved) {
    return
  }

  unsubs.push(
    ownership.onMoved((notice) => {
      const thisKey = currentWindowKey()
      if (
        notice.toWindowKey !== thisKey ||
        notice.fromWindowKey === thisKey ||
        (notice.reason !== 'window-closed' && notice.reason !== 'release')
      ) {
        return
      }
      const name = resolveMovedItemLabel(notice)
      const returnedWorkspace = resolveFirstReturnedWorkspace(notice)
      toast(translate('window.ownership.movedBackTitle', '{{name}} moved back', { name }), {
        id: `window-moved-back:${notice.fromWindowKey}`,
        description: translate(
          'window.ownership.movedBackDescription',
          'Its agents and terminals kept running.'
        ),
        classNames: TRAILING_ACTIONS_CLASS_NAMES,
        action: {
          label: translate('window.ownership.reopenAction', 'Reopen'),
          onClick: () => {
            void ownership.reopenLastClosed().catch((error: unknown) => {
              console.warn('[ownership] Reopen closed window failed:', error)
            })
          }
        },
        ...(returnedWorkspace
          ? {
              cancel: {
                label: translate('window.ownership.showAction', 'Show'),
                onClick: () => {
                  activateAndRevealWorkspace(
                    returnedWorkspace.workspaceKey,
                    returnedWorkspace.hostId
                      ? { executionHostId: returnedWorkspace.hostId }
                      : undefined
                  )
                }
              }
            }
          : {})
      })
    })
  )

  if (ownership.onMoveFailed) {
    unsubs.push(
      ownership.onMoveFailed(() => {
        toast.error(
          translate('window.ownership.moveFailedTitle', 'Could not move workspace to window')
        )
      })
    )
  }
}
