import { toast } from 'sonner'
import { TRAILING_ACTIONS_CLASS_NAMES } from '@/components/ui/sonner'
import { translate } from '@/i18n/i18n'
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
  resolveWorkspaceIdentityLabel
} from '@/runtime/window-ownership/window-ownership-toast-labels'

function activeWorkspaceIdentityOfStore(): WorkspaceIdentity | null {
  const state = useAppStore.getState()
  if (!state.activeWorktreeId) {
    return null
  }
  return workspaceIdentityForRenderer(state.activeWorktreeId, state.activeWorkspaceExecutionHostId)
}

/** Show reparent and move-failure toasts for multi-window ownership changes; closing/moving back is silent. */
export function registerWindowOwnershipMovedToast(unsubs: (() => void)[]): void {
  const ownership = window.api.ownership
  if (!ownership?.onMoved) {
    return
  }

  // Track the selected workspace just before ownership changes so the reparent toast can still show after selection sync switches away.
  let displacedActiveWorkspace: WorkspaceIdentity | null = null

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
    })
  )

  unsubs.push(
    ownership.onMoved((notice) => {
      const thisKey = currentWindowKey()
      // When re-parenting moves the selected workspace out of this window, tell the user where it went.
      if (
        notice.reason !== 'reparent' ||
        notice.fromWindowKey !== thisKey ||
        notice.toWindowKey === thisKey
      ) {
        return
      }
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
    })
  )

  if (ownership.onMoveFailed) {
    unsubs.push(
      ownership.onMoveFailed((notice) => {
        // Main may report one failed move twice.
        toast.error(moveFailedMessage(notice), {
          id: `window-move-failed:${notice.targetWindowKey}`
        })
      })
    )
  }
}
