import type { RuntimeClientEvent } from '../../shared/remote-runtime/session-graph/runtime-client-events'
import { mainProcessState as state } from '../startup/main-process-state'
import { DockNeedsYouBadge, type DockNeedsYouChange } from './dock-needs-you-badge'
import { setDockNeedsYouBadgeStop } from './dock-needs-you-badge-handle'
import {
  setUnreadDockBadgeEnabled,
  setUnreadDockBadgeNeedsYouCount
} from './unread-dock-badge-coordinator'

let badge: DockNeedsYouBadge | null = null

function botCatalogKey(bots: readonly { id: string }[]): string {
  return bots
    .map((bot) => bot.id)
    .sort()
    .join('\0')
}

function supportsDockBadge(): boolean {
  return process.platform === 'darwin' || process.platform === 'linux'
}

/**
 * Counts non-snoozed Needs you items into the Dock badge while notifications.dockUnreadBadge is on.
 * Desktop only: serve has no Dock icon, and Windows has no badge to write.
 */
export function startDockNeedsYouBadge(): void {
  if (badge || !supportsDockBadge()) {
    return
  }
  const runtime = state.core.runtime
  const settings = state.nativeSettings
  if (!runtime || !settings) {
    return
  }
  const next = new DockNeedsYouBadge({
    isEnabled: () => settings.getSettings().notifications?.dockUnreadBadge === true,
    onSettingsChanged: (listener) => settings.onSettingsChanged(listener),
    needsYouCounts: (now) => runtime.botItems.needsYouCounts(now),
    onBotsChanged: (listener) =>
      runtime.onClientEvent(
        (event: RuntimeClientEvent) => {
          if (event.type === 'botsChanged') {
            const change: DockNeedsYouChange = {
              ...(event.kinds ? { kinds: event.kinds } : {}),
              ...(event.needsYou ? { needsYou: event.needsYou } : {})
            }
            listener(change)
          }
        },
        { consumesTerminalSideEffects: false }
      ),
    onBotsWritten: (listener) => {
      // A catalog write with no bots left emits no botsChanged, so the last deletion is seen here.
      let previous = botCatalogKey(runtime.bots.list())
      return runtime.onBotsWritten(() => {
        const next = botCatalogKey(runtime.bots.list())
        if (next === previous) {
          return
        }
        previous = next
        listener()
      })
    },
    setNeedsYouCount: setUnreadDockBadgeNeedsYouCount,
    setBadgeEnabled: setUnreadDockBadgeEnabled
  })
  badge = next
  setDockNeedsYouBadgeStop(() => {
    next.stop()
    if (badge === next) {
      badge = null
    }
  })
  next.start()
}
