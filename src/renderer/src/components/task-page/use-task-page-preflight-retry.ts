import { useEffect } from 'react'
import {
  installWindowVisibilityInterval,
  isWindowVisible
} from '@/lib/window-activity/window-visibility-interval'

export function useTaskPagePreflightRetry(
  shouldRetry: boolean,
  refresh: () => Promise<void>
): void {
  useEffect(() => {
    if (!shouldRetry) {
      return
    }
    return installWindowVisibilityInterval({
      // Start after the previous check settles so the host's 30-second cache can expire.
      intervalMs: 30_000,
      runOnVisible: () => {},
      run: () => {
        if (isWindowVisible()) {
          void refresh()
        }
      }
    })
  }, [shouldRetry, refresh])
}
