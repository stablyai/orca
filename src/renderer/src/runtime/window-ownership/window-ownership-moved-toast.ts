import { toast } from 'sonner'
import { TRAILING_ACTIONS_CLASS_NAMES } from '@/components/ui/sonner'
import { translate } from '@/i18n/i18n'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  isWorkspaceOwnedByThisWindow,
  subscribeWindowOwnershipSnapshot,
  workspaceIdentityForRenderer,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { WorkspaceIdentity } from '../../../../shared/window-ownership/window-claims'
import {
  moveFailedMessage,
  resolveFirstReturnedWorkspace,
  resolveMovedItemLabel,
  resolveWorkspaceIdentityLabel
} from './window-ownership-toast-labels'

function activeWorkspaceIdentityOfStore(): WorkspaceIdentity | null {
  const state = useAppStore.getState()
  if (!state.activeWorktreeId) {
    return null
  }
  return workspaceIdentityForRenderer(state.activeWorktreeId, state.activeWorkspaceExecutionHostId)
}

/** Show return and reparent toasts in windows affected by multi-window ownership changes. */
export function registerWindowOwnershipMovedToast(unsubs: (() => void)[]): void {
  const ownership = window.api.ownership
  if (!ownership?.onMoved) {
    return
  }

  // Tie Reopen strictly to the latest closed window so an older toast can never reopen a different one (F3).
  let activeMovedBackToast: { readonly id: string; readonly fromWindowKey: string } | null = null
  let knownClaimedWindowKeys = new Set(
    getWindowOwnershipSnapshot().claims.map((entry) => entry.windowKey)
  )
  // Track the selected workspace just before ownership changes so W6 can still toast after project-window selection sync switches away.
  let displacedActiveWorkspace: WorkspaceIdentity | null = null

  const dismissActiveMovedBackToast = (): void => {
    if (!activeMovedBackToast) {
      return
    }
    const id = activeMovedBackToast.id
    activeMovedBackToast = null
    toast.dismiss(id)
  }

  unsubs.push(
    useAppStore.subscribe((next, prev) => {
      if (
        next.activeWorktreeId === prev.activeWorktreeId &&
        next.activeWorkspaceExecutionHostId === prev.activeWorkspaceExecutionHostId
      ) {
        return
      }
      if (
        prev.activeWorktreeId &&
        !isWorkspaceOwnedByThisWindow(prev.activeWorktreeId, prev.activeWorkspaceExecutionHostId)
      ) {
        displacedActiveWorkspace = workspaceIdentityForRenderer(
          prev.activeWorktreeId,
          prev.activeWorkspaceExecutionHostId
        )
        return
      }
      if (
        next.activeWorktreeId &&
        isWorkspaceOwnedByThisWindow(next.activeWorktreeId, next.activeWorkspaceExecutionHostId)
      ) {
        displacedActiveWorkspace = null
      }
    })
  )

  unsubs.push(
    subscribeWindowOwnershipSnapshot(() => {
      const state = useAppStore.getState()
      if (
        state.activeWorktreeId &&
        !isWorkspaceOwnedByThisWindow(state.activeWorktreeId, state.activeWorkspaceExecutionHostId)
      ) {
        displacedActiveWorkspace = workspaceIdentityForRenderer(
          state.activeWorktreeId,
          state.activeWorkspaceExecutionHostId
        )
      }
      const nextKeys = new Set(getWindowOwnershipSnapshot().claims.map((entry) => entry.windowKey))
      const openedNewWindow = [...nextKeys].some((key) => !knownClaimedWindowKeys.has(key))
      const closedOtherWindow =
        activeMovedBackToast !== null &&
        [...knownClaimedWindowKeys].some(
          (key) => key !== activeMovedBackToast?.fromWindowKey && !nextKeys.has(key)
        )
      knownClaimedWindowKeys = nextKeys
      if (openedNewWindow || closedOtherWindow) {
        dismissActiveMovedBackToast()
      }
    })
  )

  unsubs.push(
    ownership.onMoved((notice) => {
      const thisKey = currentWindowKey()
      // W6: when re-parenting moves the selected workspace out of this window, tell the user where it went.
      if (
        notice.reason === 'reparent' &&
        notice.fromWindowKey === thisKey &&
        notice.toWindowKey !== thisKey
      ) {
        const currentActive = activeWorkspaceIdentityOfStore()
        const movedSelected = notice.workspaces.find(
          (ws) => ws === currentActive || ws === displacedActiveWorkspace
        )
        if (!movedSelected) {
          return
        }
        if (movedSelected === displacedActiveWorkspace) {
          displacedActiveWorkspace = null
        }
        const name = resolveWorkspaceIdentityLabel(movedSelected)
        const windowLabel = formatWindowLabel(notice.toWindowKey, getWindowOwnershipSnapshot())
        const ref = workspaceRefForRenderer(movedSelected)
        toast(
          translate(
            'window.ownership.reparentedTitle',
            '{{name}} moved to {{window}} with its parent',
            { name, window: windowLabel }
          ),
          {
            id: `window-reparented:${movedSelected}`,
            classNames: TRAILING_ACTIONS_CLASS_NAMES,
            action: {
              label: translate('window.ownership.showAction', 'Show'),
              onClick: () => {
                void ownership.select(ref, { focus: true }).catch((error: unknown) => {
                  console.warn('[ownership] Failed to show reparented workspace:', error)
                })
              }
            }
          }
        )
        return
      }
      if (
        notice.toWindowKey !== thisKey ||
        notice.fromWindowKey === thisKey ||
        (notice.reason !== 'window-closed' && notice.reason !== 'release') ||
        // Owner policy: popped-out bots return silently to main with no moved-back toast or Reopen.
        notice.closedItem?.kind === 'bot'
      ) {
        return
      }
      const name = resolveMovedItemLabel(notice)
      const returnedWorkspace = resolveFirstReturnedWorkspace(notice)
      const movedTabIds = notice.tabIds && notice.tabIds.length > 0 ? notice.tabIds : null
      const toastId = `window-moved-back:${notice.fromWindowKey}`
      if (activeMovedBackToast && activeMovedBackToast.id !== toastId) {
        toast.dismiss(activeMovedBackToast.id)
      }
      activeMovedBackToast = { id: toastId, fromWindowKey: notice.fromWindowKey }
      toast(translate('window.ownership.movedBackTitle', '{{name}} moved back', { name }), {
        id: toastId,
        // Only a workspace is sure to bring agents and terminals; a tab may be an editor or browser.
        ...(movedTabIds
          ? {}
          : {
              description: translate(
                'window.ownership.movedBackDescription',
                'Its agents and terminals kept running.'
              )
            }),
        classNames: TRAILING_ACTIONS_CLASS_NAMES,
        onDismiss: () => {
          if (activeMovedBackToast?.id === toastId) {
            activeMovedBackToast = null
          }
        },
        onAutoClose: () => {
          if (activeMovedBackToast?.id === toastId) {
            activeMovedBackToast = null
          }
        },
        // No Reopen without a closed window, or for a closed tab window whose tabs were not recorded.
        ...((movedTabIds && !notice.closedItem) ||
        (notice.closedItem?.kind === 'group' && !movedTabIds)
          ? {}
          : {
              action: {
                label: translate('window.ownership.reopenAction', 'Reopen'),
                onClick: () => {
                  if (activeMovedBackToast?.fromWindowKey !== notice.fromWindowKey) {
                    return
                  }
                  activeMovedBackToast = null
                  void ownership.reopenLastClosed(notice.fromWindowKey).catch((error: unknown) => {
                    console.warn('[ownership] Reopen closed window failed:', error)
                  })
                }
              }
            }),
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
                  const firstTabId = movedTabIds?.[0]
                  if (firstTabId) {
                    useAppStore
                      .getState()
                      .activateTab(firstTabId, { worktreeId: returnedWorkspace.workspaceKey })
                  }
                }
              }
            }
          : {})
      })
    })
  )

  if (ownership.onMoveFailed) {
    unsubs.push(
      ownership.onMoveFailed((notice) => {
        toast.error(moveFailedMessage(notice))
      })
    )
  }
}
