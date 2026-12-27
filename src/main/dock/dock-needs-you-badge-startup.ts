import type { BotNeedsYouCounts } from '#shared/bots/core/bot-change-scope'
import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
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

type DockNeedsYouBadgeRuntime = {
  readonly botItems: {
    needsYouCounts: (now: number) => Promise<BotNeedsYouCounts | null>
  }
  readonly bots: {
    list: () => readonly { id: string }[]
  }
  onClientEvent: (
    listener: (event: RuntimeClientEvent) => void,
    options?: { consumesTerminalSideEffects?: boolean }
  ) => () => void
  onBotsWritten: (listener: () => void) => () => void
}

type DockNeedsYouBadgeSettings = {
  getSettings: () => { readonly notifications?: { readonly dockUnreadBadge?: boolean } }
  onSettingsChanged: (listener: (updates: { notifications?: unknown }) => void) => () => void
}

type StartDockNeedsYouBadgeDeps = {
  readonly runtime: DockNeedsYouBadgeRuntime | null
  readonly settings: DockNeedsYouBadgeSettings | null
}

/**
 * Counts non-snoozed Needs you items into the Dock badge while notifications.dockUnreadBadge is on.
 * Desktop only: serve has no Dock icon, and Windows has no badge to write.
 */
export function startDockNeedsYouBadge(deps: StartDockNeedsYouBadgeDeps): void {
  if (badge || !supportsDockBadge()) {
    return
  }
  const { runtime, settings } = deps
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
