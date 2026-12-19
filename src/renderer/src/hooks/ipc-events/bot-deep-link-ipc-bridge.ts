import { useAppStore } from '../../store'
import type { BotDeepLinkOutcome } from '../../../../shared/bot-deep-link'
import type { BotItemNoticeTarget } from '../../../../shared/bots/bot-item-notice-target'
import { watchAccessRequests } from '@/lib/bot-access-requests'
import { createLazyEventBridge } from './lazy-event-bridge'

/** Pulls until none is left, since one doorbell can stand for two links. */
function pullBotLink(
  deliverConsumed: (outcome: BotDeepLinkOutcome) => void,
  isDisposed: () => boolean
): void {
  void window.api.ui
    .consumePendingBotLink()
    .then((outcome) => {
      if (outcome) {
        // Main already popped this link; deliver even if the bridge disposed mid-flight.
        deliverConsumed(outcome)
        if (!isDisposed()) {
          pullBotLink(deliverConsumed, isDisposed)
        }
      }
    })
    .catch((error: unknown) => console.error('Failed to open the bot link:', error))
}

/** "Open in Orca" on a bot's thread: main holds the link until this window can show its tab. */
export function registerBotDeepLinkIpcBridge(unsubs: (() => void)[]): void {
  // Retain item notice clicks that arrive before workspaceSessionReady finishes restoring tabs.
  const pendingItemNotices: BotItemNoticeTarget[] = []
  let deliverItemNotice: ((target: BotItemNoticeTarget) => void) | null = null
  unsubs.push(
    window.api.ui.onOpenBotItemNotice((target) => {
      if (deliverItemNotice) {
        deliverItemNotice(target)
      } else {
        pendingItemNotices.push(target)
      }
    })
  )

  const mountReadyBridge = (): void => {
    // Links arrive rarely; their openers stay out of the boot graph until one does.
    let disposed = false
    const handlers = createLazyEventBridge(() => import('./bot-deep-link-open'))
    const itemNoticeHandlers = createLazyEventBridge(() => import('@/lib/bot-item-notice-open'))
    const deliverConsumed = (outcome: BotDeepLinkOutcome): void => {
      handlers.runConsumed((module) => module.openBotLink(outcome))
    }
    deliverItemNotice = (target: BotItemNoticeTarget): void => {
      itemNoticeHandlers.runConsumed((module) => void module.openBotItemNotice(target))
    }
    const isDisposed = (): boolean => disposed
    unsubs.push(() => {
      disposed = true
      deliverItemNotice = null
      handlers.dispose()
      itemNoticeHandlers.dispose()
    })
    unsubs.push(watchAccessRequests())
    unsubs.push(window.api.ui.onBotLinkPending(() => pullBotLink(deliverConsumed, isDisposed)))
    pullBotLink(deliverConsumed, isDisposed)
    for (const target of pendingItemNotices.splice(0)) {
      deliverItemNotice(target)
    }
  }

  // Startup restoration replaces tabs; keep the link in main until it finishes.
  if (!useAppStore.getState().workspaceSessionReady) {
    const unsubscribe = useAppStore.subscribe((state) => {
      if (state.workspaceSessionReady) {
        unsubscribe()
        mountReadyBridge()
      }
    })
    unsubs.push(unsubscribe)
    return
  }
  mountReadyBridge()
}
