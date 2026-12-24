import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { readSidebarRevealTarget } from '@/components/sidebar/sidebar-reveal-target-state'
import {
  SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT,
  type ScrollToCurrentWorkspaceRevealRequestDetail
} from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { changedCollapsedGroupKeys } from '@/store/slices/ui/collapsed-group-toggle'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  isProjectOrPinnedSectionGroupKey,
  PROJECTS_SECTION_GROUP_KEY
} from '../../../../../../shared/sidebar-list/sections/group-keys'
import { sidebarRevealTargetKey } from '../../../../../../shared/sidebar-list/sidebar-reveal-target'
import { watchHeldRename } from './watch-pending-sidebar-rename'

const requestKeys = [
  'pendingRevealWorktree',
  'pendingRevealSidebarRow',
  'renamingWorktreeId'
] as const

function readRequests() {
  const state = useAppStore.getState()
  return requestKeys.map((key) => state[key])
}

type HeldRequest = {
  detail: ScrollToCurrentWorkspaceRevealRequestDetail | undefined
  targetKey: string | null
}

/** Projects waits for its listener. Agents/closed hold requests until the workspace list mounts. */
export function useHeldWorkspaceRevealRequest(
  owner: 'projects' | 'agents' | 'closed' | null,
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
    let captured = readRequests()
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
      captured = readRequests()
      pending.current = { detail, targetKey: target && sidebarRevealTargetKey(target) }
      if (owner === 'agents') {
        appStoreActions.setSidebarBody('workspaces')
      }
      if (detail && 'beginRename' in detail && detail.beginRename) {
        stopRename = watchHeldRename(cancel)
      }
    }
    let previous = collapsedGroups
    const unsubscribe = subscribeAppStoreKeys([...requestKeys, 'collapsedGroups'], () => {
      const state = useAppStore.getState()
      const next = state.collapsedGroups
      const projectsFolded =
        owner === 'projects' &&
        (pending.current || replayedRename) &&
        next !== previous &&
        (changedCollapsedGroupKeys(previous, next) ?? [...next]).some(
          (key) =>
            next.has(key) &&
            !previous.has(key) &&
            (key === PROJECTS_SECTION_GROUP_KEY || isProjectOrPinnedSectionGroupKey(key))
        )
      previous = next
      if (
        projectsFolded ||
        requestKeys.some((key, i) => state[key] && state[key] !== captured[i])
      ) {
        cancel()
      }
    })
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

export function useWorkspaceRevealBodyRedirect(
  agentsBodyShowing: boolean,
  rowsUnmounted = false
): void {
  const owner = rowsUnmounted ? 'closed' : agentsBodyShowing ? 'agents' : null
  const release = useHeldWorkspaceRevealRequest(owner)
  useEffect(() => {
    if (!owner) {
      release()
    }
  }, [owner, release])
}
