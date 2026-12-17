import { useEffect, useRef } from 'react'
import { SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { appStoreActions } from '@/store/actions'

/** Hold the latest reveal request while `holding`; replay it once the list's listener mounts. */
export function useHeldWorkspaceRevealRequest(holding: boolean, onHold?: () => void): void {
  const pendingDetailRef = useRef<{ detail: unknown } | null>(null)

  useEffect(() => {
    if (!holding) {
      return
    }
    const onRequest = (event: Event): void => {
      pendingDetailRef.current = { detail: event instanceof CustomEvent ? event.detail : undefined }
      onHold?.()
    }
    window.addEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, onRequest)
    return () => {
      window.removeEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, onRequest)
    }
  }, [holding, onHold])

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
