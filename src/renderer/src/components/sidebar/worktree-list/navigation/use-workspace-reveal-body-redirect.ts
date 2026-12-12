import { useEffect, useRef } from 'react'
import { SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { appStoreActions } from '@/store/actions'

const showWorkspacesBody = (): void => appStoreActions.setSidebarBody('workspaces')
const openSidebar = (): void => appStoreActions.setSidebarOpen(true)

/** While the list can't hear reveal requests, capture one, `show` the list, and replay it after the listener mounts. */
function useRevealRequestReplay(listUnavailable: boolean, show: () => void): void {
  const pendingDetailRef = useRef<{ detail: unknown } | null>(null)

  useEffect(() => {
    if (!listUnavailable) {
      return
    }
    const onRequest = (event: Event): void => {
      pendingDetailRef.current = { detail: event instanceof CustomEvent ? event.detail : undefined }
      show()
    }
    window.addEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, onRequest)
    return () => {
      window.removeEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, onRequest)
    }
  }, [listUnavailable, show])

  useEffect(() => {
    if (listUnavailable) {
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
  }, [listUnavailable])
}

/** Capture reveal requests while Agents hides the list; switch to Spaces and replay after the listener mounts. */
export function useWorkspaceRevealBodyRedirect(agentsBodyShowing: boolean): void {
  useRevealRequestReplay(agentsBodyShowing, showWorkspacesBody)
}

/** Capture reveal requests while a closed sidebar has no rows; open it and replay after the list mounts. */
export function useWorkspaceRevealClosedRedirect(rowsMounted: boolean): void {
  useRevealRequestReplay(!rowsMounted, openSidebar)
}
