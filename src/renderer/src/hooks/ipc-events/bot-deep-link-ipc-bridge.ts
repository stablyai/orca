import { useAppStore } from '../../store'
import { watchAccessRequests } from '@/lib/bot-access-requests'

/** Pulls until none is left, since one doorbell can stand for two links. */
function pullBotLink(): void {
  void window.api.ui
    .consumePendingBotLink()
    .then(async (outcome) => {
      if (outcome) {
        const { openBotLink } = await import('./bot-deep-link-open')
        openBotLink(outcome)
        pullBotLink()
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
  unsubs.push(watchAccessRequests())
  unsubs.push(window.api.ui.onBotLinkPending(pullBotLink))
  pullBotLink()
}
