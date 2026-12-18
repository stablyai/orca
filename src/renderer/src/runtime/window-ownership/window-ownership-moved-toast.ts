import { toast } from 'sonner'
import { TRAILING_ACTIONS_CLASS_NAMES } from '@/components/ui/sonner'
import { translate } from '@/i18n/i18n'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import { moveTabsToWindow, moveTabToNewWindow } from '@/lib/workspace/ownership/tab-window-moves'
import {
  claimWindowItems,
  currentWindowKey,
  getWindowOwnershipSnapshot,
  isWorkspaceOwnedByThisWindow,
  releaseWindowItem,
  releaseWindowItems,
  subscribeWindowOwnershipSnapshot,
  workspaceIdentityForRenderer,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { WorkspaceIdentity } from '../../../../shared/window-ownership/window-claims'
import type { OwnershipMoveFailedRetry } from '../../../../shared/window-ownership/window-ownership-contracts'
import { moveFailedMessage, resolveWorkspaceIdentityLabel } from './window-ownership-toast-labels'

export async function retryUnsavedBrowserPageMove(retry: OwnershipMoveFailedRetry): Promise<void> {
  const opts = { discardUnsavedBrowserPages: true } as const
  if (retry.kind === 'release') {
    const ok = await releaseWindowItem(retry.windowKey, retry.item, opts)
    if (!ok) {
      toast.error(moveFailedMessage({ workspaces: [], targetWindowKey: '', reason: 'move_failed' }))
    }
    return
  }
  if (retry.kind === 'releaseItems') {
    const ok = await releaseWindowItems(retry.items, opts)
    if (!ok) {
      toast.error(moveFailedMessage({ workspaces: [], targetWindowKey: '', reason: 'move_failed' }))
    }
    return
  }
  const result =
    retry.kind === 'claim'
      ? await claimWindowItems(retry.items, retry.target, {
          ...opts,
          ...(retry.dropPoint ? { dropPoint: retry.dropPoint } : {})
        })
      : retry.target === 'new-window'
        ? retry.tabIds.length > 0
          ? await moveTabToNewWindow(
              workspaceRefForRenderer(retry.workspace),
              retry.tabIds[0],
              undefined,
              opts
            )
          : { ok: true as const, windowKey: '' }
        : await moveTabsToWindow(
            workspaceRefForRenderer(retry.workspace),
            retry.tabIds,
            retry.target.windowKey,
            opts
          )
  // commit_failed already sends an ownership:moveFailed notice from main.
  if (!result.ok && result.code !== 'commit_failed') {
    toast.error(moveFailedMessage({ workspaces: [], targetWindowKey: '', reason: result.code }))
  }
}

function activeWorkspaceIdentityOfStore(): WorkspaceIdentity | null {
  const state = useAppStore.getState()
  if (!state.activeWorktreeId) {
    return null
  }
  return workspaceIdentityForRenderer(state.activeWorktreeId, state.activeWorkspaceExecutionHostId)
}

/** Show reparent (W6) and move-failure toasts for multi-window ownership changes; closing/moving back is silent. */
export function registerWindowOwnershipMovedToast(unsubs: (() => void)[]): void {
  const ownership = window.api.ownership
  if (!ownership?.onMoved) {
    return
  }

  // Track the selected workspace just before ownership changes so W6 can still toast after selection sync switches away.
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
      // W6: when re-parenting moves the selected workspace out of this window, tell the user where it went.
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
        if (notice.reason === 'unsaved_browser_page' && notice.retry) {
          const retry = notice.retry
          toast.error(moveFailedMessage(notice), {
            id: `window-move-failed:unsaved-browser-page:${currentWindowKey()}`,
            duration: 10_000,
            classNames: TRAILING_ACTIONS_CLASS_NAMES,
            action: {
              label: translate('window.ownership.moveAnywayAction', 'Move anyway'),
              onClick: () => {
                void retryUnsavedBrowserPageMove(retry).catch((error: unknown) => {
                  console.warn('[ownership] Failed to force-move window:', error)
                })
              }
            }
          })
          return
        }
        toast.error(moveFailedMessage(notice))
      })
    )
  }
}
