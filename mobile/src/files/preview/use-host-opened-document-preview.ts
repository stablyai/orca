import { useEffect } from 'react'
import { AppState } from 'react-native'
import { useRouter } from 'expo-router'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { subscribeSharedClientEvents } from '../../transport/connection/shared-client-events'
import { createMobileFilePreviewHref } from './mobile-file-preview-route'

// `open a.png` twice in a row, or `open` racing a reconnect replay, should push one preview.
const REPEAT_WINDOW_MS = 2_000

/** Shows a native preview when a terminal on this host runs `open`/`xdg-open` on a worktree file. */
export function useHostOpenedDocumentPreview(hostId: string | undefined): void {
  const router = useRouter()
  // Passive: listening must never be the reason the phone connects to a host.
  const { client } = useHostClient(hostId, { passive: true })

  useEffect(() => {
    if (!client || !hostId) {
      return
    }
    let lastKey = ''
    let lastAt = 0
    return subscribeSharedClientEvents(client, (event) => {
      if (event.type !== 'terminalDocumentOpened' || AppState.currentState !== 'active') {
        return
      }
      const key = `${event.worktreeId}\0${event.relativePath}`
      const now = Date.now()
      if (key === lastKey && now - lastAt < REPEAT_WINDOW_MS) {
        return
      }
      lastKey = key
      lastAt = now
      router.push(
        createMobileFilePreviewHref({
          hostId,
          worktreeId: event.worktreeId,
          source: 'worktree',
          relativePath: event.relativePath,
          readOnly: '1'
        })
      )
    })
  }, [client, hostId, router])
}
