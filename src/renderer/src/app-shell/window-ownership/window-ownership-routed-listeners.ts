import { createLazyEventBridge } from '@/hooks/ipc-events/lazy-event-bridge'
import {
  isLinkOpenModifier,
  openRecoveryRevision,
  subscribeOpenRecoverySupersession,
  supersedeOpenRecovery,
  takeLinkOpenOrder
} from '@/lib/links/link-open-request'
import { showOpenRequestFailedToast } from '@/lib/open-request-failure-toast'
import { toast } from 'sonner'
import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'
import type { WindowWorkspaceRef } from '../../../../shared/window-ownership/window-claims'
import type { OwnershipAgentLaunchRequest } from '../../../../shared/window-ownership/window-ownership-contracts'
import type { createOwnerWindowAgentLaunchHandler } from './window-ownership-agent-launch-listener'

let latestWindowInputOrder = 0

/** Listen in any full window for cross-window bot open requests routed by main. */
export function installBotOpenRoutingListener(unsubs: (() => void)[]): void {
  if (typeof window === 'undefined') {
    return
  }
  const ownership = window.api?.ownership
  let lastInputAt = 0
  let lastInputOrder = 0
  let lastItemAt = 0
  let active = true
  let recoveryShown = false
  const recoveryId = 'pending-bot-question-failed'
  const clearRecovery = (): void => {
    if (recoveryShown) {
      recoveryShown = false
      toast.dismiss(recoveryId)
    }
  }
  const stopRecoveryWatch = subscribeOpenRecoverySupersession(clearRecovery)
  unsubs.push(() => {
    active = false
    clearRecovery()
    stopRecoveryWatch()
  })
  if (ownership?.onBotOpen || ownership?.consumePendingBotOpen) {
    // The new owner can receive input while a click is still loading in the previous window.
    const recordInput = (event: Event): void => {
      if (isLinkOpenModifier(event)) {
        return
      }
      clearRecovery()
      lastInputAt = Date.now()
      lastInputOrder = takeLinkOpenOrder()
      latestWindowInputOrder = lastInputOrder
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
    const revision = openRecoveryRevision()
    if (target.kind === 'item' && !request.reviewId) {
      // A previous owner can finish forwarding after a newer item arrived here.
      const at = target.forwardedClickAt ?? receivedAt
      if (target.forwardedClickAt !== undefined && at < lastItemAt) {
        return
      }
      lastItemAt = at
    }
    handlers.runConsumed((module) => {
      if (!active && target.kind === 'chat' && target.question && !request.reviewId) {
        if (
          revision === openRecoveryRevision() &&
          latestWindowInputOrder <= Math.max(openOrder, lastInputOrder)
        ) {
          showOpenRequestFailedToast(recoveryId)
        }
        return
      }
      return module.applyBotOpenRequest(request, openOrder, (forwardedClickAt) =>
        forwardedClickAt === undefined
          ? lastInputOrder > openOrder
          : lastInputAt >= forwardedClickAt
      )
    }, showOpenRequestFailedToast)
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
        if (request.target.kind !== 'web' || !request.target.background) {
          supersedeOpenRecovery()
        }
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
    const pendingRevision = openRecoveryRevision()
    void consumePending()
      .then((pending) => {
        if (pending) {
          const target = pending.target
          if (!active && target.kind === 'chat' && target.question && !pending.reviewId) {
            if (
              openRecoveryRevision() === pendingRevision &&
              latestWindowInputOrder <= Math.max(pendingOrder, lastInputOrder)
            ) {
              showOpenRequestFailedToast(recoveryId)
            }
            return
          }
          if (
            target.kind === 'chat' &&
            target.question &&
            !target.question.expired &&
            !pending.reviewId &&
            lastInputOrder > pendingOrder
          ) {
            if (openRecoveryRevision() === pendingRevision) {
              showOpenRequestFailedToast(recoveryId)
              recoveryShown = active
            }
            return
          }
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
