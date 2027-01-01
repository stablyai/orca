// A host announces no change when time alone moves the last 24 hours, so a shown Activity asks again.
import { useEffect } from 'react'
import { botTarget } from '@/lib/bot-hosts'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { noteRelayedHostCatchUp } from '@/runtime/rpc/calls/runtime-rpc-background-read'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type { Bot } from '#shared/bot-types'
import { onBotDocumentVisibilityChange } from '@/lib/bots/hosts/bot-visibility-listener'

const BOT_ACTIVITY_REREAD_MS = 15 * 60_000
const CHECK_MS = 60_000

/** While mounted and the window visible, `refresh` once `read` is 15 minutes old by this
 *  computer's clock, and when the window shows again. `refresh` must be stable. */
export function useBotActivityReread(
  hostId: Bot['hostId'],
  /** The landed read; each new one restarts its age. */
  read: object | null,
  refresh: () => void
): void {
  useEffect(() => {
    if (!read) {
      return
    }
    let askedAt = Date.now()
    const reread = (): void => {
      askedAt = Date.now()
      // A timer's read, not a person's: it must not keep an idle host awake.
      const environmentId = runtimeTargetEnvironmentId(botTarget({ hostId }))
      if (environmentId) {
        noteRelayedHostCatchUp(environmentId)
      }
      refresh()
    }
    const stopTimer = installWindowVisibilityInterval({
      run: () => {
        if (Date.now() - askedAt >= BOT_ACTIVITY_REREAD_MS) {
          reread()
        }
      },
      intervalMs: CHECK_MS
    })
    const stopVisibility = onBotDocumentVisibilityChange(() => {
      if (document.visibilityState === 'visible') {
        reread()
      }
    })
    return () => {
      stopTimer()
      stopVisibility()
    }
  }, [hostId, read, refresh])
}
