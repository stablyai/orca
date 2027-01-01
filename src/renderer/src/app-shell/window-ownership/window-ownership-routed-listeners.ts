import { runBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { withBotThreadOpenNavigation } from '@/lib/agent-session/open/bot-thread-open-navigation'
import { createLazyEventBridge } from '@/hooks/ipc-events/lazy-event-bridge'
import { isLinkOpenModifier, takeLinkOpenOrder } from '@/lib/links/link-open-request'
import { showOpenRequestFailedToast } from '@/lib/open-request-failure-toast'
import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'
import type { WindowWorkspaceRef } from '../../../../shared/window-ownership/window-claims'
import type {
  OwnershipAgentLaunchRequest,
  OwnershipNotesSendTargetsQuery,
  OwnershipSendNotesToAgentRequest
} from '../../../../shared/window-ownership/window-ownership-contracts'
import type * as BotOpenHandlers from './bot-open-routing-listener'
import type { createOwnerWindowAgentLaunchHandler } from './window-ownership-agent-launch-listener'

/** Listen in any full window for cross-window bot open requests routed by main. */
export function installBotOpenRoutingListener(unsubs: (() => void)[]): void {
  if (typeof window === 'undefined') {
    return
  }
  const ownership = window.api?.ownership
  let lastInputAt = 0
  let lastInputOrder = 0
  let lastItemAt = 0
  if (ownership?.onBotOpen || ownership?.consumePendingBotOpen) {
    // The new owner can receive input while a click is still loading in the previous window.
    const recordInput = (event: Event): void => {
      if (isLinkOpenModifier(event)) {
        return
      }
      lastInputAt = Date.now()
      lastInputOrder = takeLinkOpenOrder()
    }
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    window.addEventListener('keydown', recordInput, options)
    window.addEventListener('pointerdown', recordInput, options)
    unsubs.push(() => controller.abort())
  }
  // Bot open handlers pull in file-link and chat-launch code no idle window needs.
  const handlers = createLazyEventBridge(
    () => import('@/app-shell/window-ownership/bot-open-routing-listener'),
    'bot-open-routing'
  )
  unsubs.push(handlers.dispose)
  // Main keeps no copy of what it sends here, so a load failure must say so, not reload it away.
  const applyBotOpen = (request: BotOpenRequest, openOrder: number, receivedAt: number): void => {
    const { target } = request
    if (target.kind === 'item' && !request.reviewId) {
      // Only older payloads need a timestamp check. Main already ordered numbered
      // clicks and may have released a newer one for a different Home.
      const at = target.forwardedClickAt ?? receivedAt
      if (
        request.itemOpenOrder === undefined &&
        target.forwardedClickAt !== undefined &&
        at < lastItemAt
      ) {
        return
      }
      lastItemAt = at
    }
    const hasNewerInput = (forwardedClickAt?: number): boolean =>
      forwardedClickAt === undefined ? lastInputOrder > openOrder : lastInputAt >= forwardedClickAt
    if (target.kind !== 'item' || request.itemOpenOrder === undefined) {
      handlers.runConsumed(
        (module) => module.applyBotOpenRequest(request, openOrder, hasNewerInput),
        showOpenRequestFailedToast
      )
      return
    }

    const superseded = () =>
      (target.followChat === true || target.forwardedClickAt !== undefined) &&
      hasNewerInput(target.forwardedClickAt)
    const release = (): void => {
      void ownership?.openBot?.({ ...request, itemOpenCancelled: true }).catch(() => {})
    }
    if (superseded()) {
      return release()
    }

    // Start both local and paired clicks on arrival. Deferring only one until the
    // handler loads can let an earlier click cancel a later one.
    const ready = Promise.withResolvers<typeof BotOpenHandlers | null>()
    const opening = runBotThreadOpen(
      `owner-item:${request.itemOpenOrder}`,
      (signal) =>
        withBotThreadOpenNavigation(
          signal,
          async (navigate) => {
            signal.addEventListener('abort', release, { once: true })
            let handled = false
            try {
              const module = await ready.promise
              if (module && !signal.aborted && !superseded()) {
                handled = await module.openOrderedItem(request, signal, navigate, superseded)
              }
            } finally {
              signal.removeEventListener('abort', release)
              if (!handled && !signal.aborted) {
                release()
              }
            }
          },
          { ignoreAutomaticSelection: true }
        ),
      { supersede: true }
    )
    handlers.runConsumed(
      (module) => {
        ready.resolve(module)
        return opening
      },
      () => {
        ready.resolve(null)
        showOpenRequestFailedToast()
      }
    )
  }
  // Main pushes live opens only once it has answered the pull below, but a push can overtake that
  // answer, so live opens wait for it and the older buffered one is applied first.
  const consumePending = ownership?.consumePendingBotOpen
  type Open = Parameters<typeof applyBotOpen>
  let heldOpens: Open[] | null = consumePending ? [] : null
  if (ownership?.onBotOpen) {
    unsubs.push(
      ownership.onBotOpen((request) => {
        const open: Open = [request, takeLinkOpenOrder(), Date.now()]
        if (heldOpens) {
          heldOpens.push(open)
        } else {
          applyBotOpen(...open)
        }
      })
    )
  }
  if (ownership?.onMoveRemoteFolderToNewWindow) {
    unsubs.push(
      ownership.onMoveRemoteFolderToNewWindow((ref: WindowWorkspaceRef) =>
        handlers.runConsumed(
          (module) => module.handleMoveRemoteFolderToNewWindow(ref),
          showOpenRequestFailedToast
        )
      )
    )
  }
  if (consumePending) {
    const pendingOrder = takeLinkOpenOrder()
    const pendingAt = Date.now()
    void consumePending()
      .then((pending) => {
        if (pending) {
          applyBotOpen(pending, pendingOrder, pendingAt)
        }
      })
      .catch(() => {})
      .finally(() => {
        const held = heldOpens ?? []
        heldOpens = null
        for (const open of held) {
          applyBotOpen(...open)
        }
      })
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

/** Answer sibling windows' active-session queries and cross-window note sends for split workspaces. */
export function installWindowOwnershipNotesSendListener(unsubs: (() => void)[]): void {
  const ownership = typeof window !== 'undefined' ? window.api?.ownership : undefined
  if (
    !ownership?.onNotesSendTargetsRequest ||
    !ownership?.replyNotesSendTargets ||
    !ownership?.onSendNotesToAgentRequest ||
    !ownership?.replySendNotesToAgent
  ) {
    return
  }
  const handlers = createLazyEventBridge(() => import('./window-ownership-notes-send-listener'))
  const replyTargets = ownership.replyNotesSendTargets
  const replySend = ownership.replySendNotesToAgent
  unsubs.push(
    handlers.dispose,
    ownership.onNotesSendTargetsRequest(
      handlers.bind((module, query: OwnershipNotesSendTargetsQuery) => {
        module.handleNotesSendTargetsQuery(query, replyTargets)
      })
    ),
    ownership.onSendNotesToAgentRequest(
      handlers.bind((module, request: OwnershipSendNotesToAgentRequest) => {
        void module.handleSendNotesToAgentRequest(request, replySend)
      })
    )
  )
}
