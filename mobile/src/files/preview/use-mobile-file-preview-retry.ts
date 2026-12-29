import { useMemo } from 'react'
import { useForceReconnect } from '../../transport/connection/host-client-hooks'
import { connectionRetryAction } from '../../transport/connection/connection-retry-action'
import type { MobileFilePreviewResult } from './mobile-file-preview-response'

/** Retry for a failed or waiting preview: re-dial the host when the link is down, else load again. */
export function useMobileFilePreviewRetry(
  hostId: string | undefined,
  preview: MobileFilePreviewResult,
  connState: string,
  loadPreview: () => Promise<void>
): (() => void) | null {
  const forceReconnect = useForceReconnect()
  return useMemo(() => {
    if (preview.status === 'error' && preview.unavailable) {
      return null
    }
    return connectionRetryAction({
      hostId,
      needsReconnect:
        preview.status === 'waiting' ||
        (preview.status === 'error' && preview.reconnect) ||
        connState !== 'connected',
      forceReconnect,
      reload: () => void loadPreview()
    })
  }, [connState, forceReconnect, hostId, loadPreview, preview])
}
