import { createLazyEventBridge } from '@/hooks/ipc-events/lazy-event-bridge'
import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'
import type { WindowWorkspaceRef } from '../../../../shared/window-ownership/window-claims'
import type { OwnershipAgentLaunchRequest } from '../../../../shared/window-ownership/window-ownership-contracts'
import type { createOwnerWindowAgentLaunchHandler } from './window-ownership-agent-launch-listener'

/** Listen in any full window for cross-window bot open requests routed by main. */
export function installBotOpenRoutingListener(unsubs: (() => void)[]): void {
  if (typeof window === 'undefined') {
    return
  }
  const ownership = window.api?.ownership
  // Bot open handlers pull in file-link and chat-launch code no idle window needs.
  const handlers = createLazyEventBridge(
    () => import('./bot-open-routing-listener'),
    'bot-open-routing'
  )
  unsubs.push(handlers.dispose)
  if (ownership?.onBotOpen) {
    unsubs.push(
      ownership.onBotOpen(
        handlers.bind((module, request: BotOpenRequest) => void module.applyBotOpenRequest(request))
      )
    )
  }
  if (ownership?.onMoveRemoteFolderToNewWindow) {
    unsubs.push(
      ownership.onMoveRemoteFolderToNewWindow(
        handlers.bind(
          (module, ref: WindowWorkspaceRef) => void module.handleMoveRemoteFolderToNewWindow(ref)
        )
      )
    )
  }
  if (ownership?.onOpenRemoteBotInNewWindow) {
    const remoteBotViewHandlers = createLazyEventBridge(
      () => import('@/lib/bot-view/bot-view-local-tabs'),
      'bot-view-remote-open'
    )
    unsubs.push(
      remoteBotViewHandlers.dispose,
      ownership.onOpenRemoteBotInNewWindow(
        remoteBotViewHandlers.bind(
          (module, ref: WindowWorkspaceRef) => void module.handleOpenRemoteBotInNewWindow(ref)
        )
      )
    )
  }
  const consumePending = ownership?.consumePendingBotOpen
  if (consumePending) {
    void consumePending()
      .then((pending) => {
        if (pending) {
          // Main already removed it, so this must run even if this install was disposed meanwhile.
          handlers.runConsumed((module) => module.applyBotOpenRequest(pending))
        }
      })
      .catch(() => {})
  }
}

/** Receive main-routed cross-window agent launches for workspaces owned by this window. */
export function installWindowOwnershipAgentLaunchListener(unsubs: (() => void)[]): void {
  const ownership = typeof window !== 'undefined' ? window.api?.ownership : undefined
  if (!ownership?.onLaunchAgent || !ownership?.replyLaunchAgentResult) {
    return
  }
  const handlers = createLazyEventBridge(() => import('./window-ownership-agent-launch-listener'))
  let handler: ReturnType<typeof createOwnerWindowAgentLaunchHandler> | null = null
  unsubs.push(
    handlers.dispose,
    ownership.onLaunchAgent(
      handlers.bind((module, request: OwnershipAgentLaunchRequest) => {
        handler ??= module.createOwnerWindowAgentLaunchHandler(ownership)
        void handler.handle(request)
      })
    )
  )
}
