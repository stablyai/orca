import { useEffect, useRef } from 'react'
import { readSidebarRevealTarget } from '@/components/sidebar/sidebar-reveal-target-state'
import {
  SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT,
  type ScrollToCurrentWorkspaceRevealRequestDetail
} from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { appStoreActions } from '@/store/actions'
import type { SidebarRevealTarget } from '../../../../../../shared/sidebar-list/sidebar-reveal-target'

/** Whether the Projects list owns a reveal request; the Bots section handles its own rows. */
export function isProjectsListRevealRequest(
  detail: ScrollToCurrentWorkspaceRevealRequestDetail | undefined,
  readSection: () => SidebarRevealTarget['section'] = () => readSidebarRevealTarget().section
): boolean {
  return detail?.target?.type === 'sidebar-row' || readSection() === 'projects'
}

/** Hold the latest reveal request while `holding`; replay it once the list's listener mounts. */
export function useHeldWorkspaceRevealRequest(
  holding: boolean,
  onHold?: () => void,
  shouldHold?: (detail: ScrollToCurrentWorkspaceRevealRequestDetail | undefined) => boolean
): void {
  const pendingDetailRef = useRef<{ detail: unknown } | null>(null)

  useEffect(() => {
    if (!holding) {
      return
    }
    const onRequest = (event: Event): void => {
      const detail = event instanceof CustomEvent ? event.detail : undefined
      if (shouldHold && !shouldHold(detail)) {
        return
      }
      pendingDetailRef.current = { detail }
      onHold?.()
    }
    window.addEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, onRequest)
    return () => {
      window.removeEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, onRequest)
    }
  }, [holding, onHold, shouldHold])

  useEffect(() => {
    if (holding) {
      return
    }
    const pending = pendingDetailRef.current
    if (!pending) {
      return
    }
    pendingDetailRef.current = null
    // Child list effects install its listener before this parent effect replays the request.
    window.dispatchEvent(
      new CustomEvent(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, { detail: pending.detail })
    )
  }, [holding])
}

function showWorkspacesBody(): void {
  appStoreActions.setSidebarBody('workspaces')
}

/** Capture reveal requests while Agents hides the list; switch to Spaces and replay after the listener mounts. */
export function useWorkspaceRevealBodyRedirect(agentsBodyShowing: boolean): void {
  useHeldWorkspaceRevealRequest(agentsBodyShowing, showWorkspacesBody)
}
