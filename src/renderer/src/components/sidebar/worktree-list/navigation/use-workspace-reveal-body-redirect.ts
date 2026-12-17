import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { readSidebarRevealTarget } from '@/components/sidebar/sidebar-reveal-target-state'
import {
  SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT,
  type ScrollToCurrentWorkspaceRevealRequestDetail
} from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { PROJECTS_SECTION_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { sidebarRevealTargetKey } from '../../../../../../shared/sidebar-list/sidebar-reveal-target'
import { watchPendingSidebarRename } from './watch-pending-sidebar-rename'

type HeldRequest = {
  detail: ScrollToCurrentWorkspaceRevealRequestDetail | undefined
  targetKey: string | null
}

function watchHeldRename(cancel: () => void): () => void {
  const retry = () => document.querySelector('[data-chunk-recovery="sidebar.worktree-list"]')
  const stop = watchPendingSidebarRename(retry, cancel)
  const onKeyDown = (event: KeyboardEvent): void => {
    if ((event.key === 'Enter' || event.key === ' ') && event.target === retry()) {
      return
    }
    cancel()
  }
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('beforeinput', cancel, true)
  return () => {
    stop()
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('beforeinput', cancel, true)
  }
}

/** Projects waits for its listener. Agents redirects both sections to the workspaces body. */
export function useHeldWorkspaceRevealRequest(
  owner: 'projects' | 'agents' | null,
  readTarget = readSidebarRevealTarget
): () => void {
  const pending = useRef<HeldRequest | null>(null)
  const listening = useRef(false)

  useLayoutEffect(() => {
    if (!owner) {
      return
    }
    listening.current = true
    const { pendingRevealWorktree, collapsedGroups } = useAppStore.getState()
    // A viewport failure can unmount the row watcher after the list replayed a rename.
    let replayedRename =
      owner === 'projects' &&
      pendingRevealWorktree?.beginRename &&
      readTarget().section === 'projects'
        ? pendingRevealWorktree
        : null
    let stopRename: (() => void) | undefined
    const cancel = (): void => {
      stopRename?.()
      stopRename = undefined
      pending.current = null
      if (replayedRename) {
        const request = replayedRename
        replayedRename = null
        appStoreActions.clearPendingRevealWorktreeId(request)
      }
    }
    if (replayedRename) {
      stopRename = watchHeldRename(cancel)
    }
    const onRequest = (event: Event): void => {
      if (!listening.current) {
        return
      }
      // Even a request handled immediately by Bots supersedes a held Projects rename.
      cancel()
      const detail: ScrollToCurrentWorkspaceRevealRequestDetail | undefined =
        event instanceof CustomEvent ? event.detail : undefined
      const target = detail?.target?.type === 'sidebar-row' ? null : readTarget()
      if (owner === 'projects' && target && target.section !== 'projects') {
        return
      }
      pending.current = { detail, targetKey: target && sidebarRevealTargetKey(target) }
      if (owner === 'agents') {
        appStoreActions.setSidebarBody('workspaces')
      }
      if (detail && 'beginRename' in detail && detail.beginRename) {
        stopRename = watchHeldRename(cancel)
      }
    }
    let folded = collapsedGroups.has(PROJECTS_SECTION_GROUP_KEY)
    const unsubscribe = subscribeAppStoreKeys(
      ['pendingRevealWorktree', 'pendingRevealSidebarRow', 'renamingWorktreeId', 'collapsedGroups'],
      () => {
        const state = useAppStore.getState()
        const nextFolded = state.collapsedGroups.has(PROJECTS_SECTION_GROUP_KEY)
        if (
          (owner === 'projects' && !folded && nextFolded) ||
          state.pendingRevealWorktree !== replayedRename ||
          state.pendingRevealSidebarRow ||
          state.renamingWorktreeId
        ) {
          cancel()
        }
        folded = nextFolded
      }
    )
    window.addEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, onRequest)
    return () => {
      unsubscribe()
      stopRename?.()
      window.removeEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, onRequest)
      if (owner === 'projects') {
        pending.current = null
      }
    }
  }, [owner, readTarget])

  return useCallback(() => {
    listening.current = false
    const request = pending.current
    pending.current = null
    if (
      !request ||
      (request.targetKey !== null && request.targetKey !== sidebarRevealTargetKey(readTarget()))
    ) {
      return
    }
    window.dispatchEvent(
      new CustomEvent(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, { detail: request.detail })
    )
  }, [readTarget])
}

export function useWorkspaceRevealBodyRedirect(agentsBodyShowing: boolean): void {
  const release = useHeldWorkspaceRevealRequest(agentsBodyShowing ? 'agents' : null)
  useEffect(() => {
    if (!agentsBodyShowing) {
      release()
    }
  }, [agentsBodyShowing, release])
}
