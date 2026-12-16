import { useAppStore } from '../../store'
import type { BotDeepLinkOutcome } from '../../../../shared/bot-deep-link'
import { watchAccessRequests } from '@/lib/bot-access-requests'
import { createLazyEventBridge } from './lazy-event-bridge'

/** Pulls until none is left, since one doorbell can stand for two links. */
function pullBotLink(openBotLink: (outcome: BotDeepLinkOutcome) => void): void {
  void window.api.ui
    .consumePendingBotLink()
    .then((outcome) => {
      if (outcome) {
        openBotLink(outcome)
        pullBotLink(openBotLink)
      }
    })
    .catch((error: unknown) => console.error('Failed to open the bot link:', error))
}

/** "Open in Orca" on a bot's thread: main holds the link until this window can show its tab. */
export function registerBotDeepLinkIpcBridge(unsubs: (() => void)[]): void {
  // Startup restoration replaces tabs; keep the link in main until it finishes.
  if (!useAppStore.getState().workspaceSessionReady) {
    const unsubscribe = useAppStore.subscribe((state) => {
      if (state.workspaceSessionReady) {
        unsubscribe()
        registerBotDeepLinkIpcBridge(unsubs)
      }
    })
    unsubs.push(unsubscribe)
    return
  }
  // Links arrive rarely; their openers stay out of the boot graph until one does.
  const handlers = createLazyEventBridge(() => import('./bot-deep-link-open'))
  const openBotLink = handlers.bind((module, outcome: BotDeepLinkOutcome) =>
    module.openBotLink(outcome)
  )
  unsubs.push(handlers.dispose)
  unsubs.push(watchAccessRequests())
  unsubs.push(window.api.ui.onBotLinkPending(() => pullBotLink(openBotLink)))
  pullBotLink(openBotLink)
}
