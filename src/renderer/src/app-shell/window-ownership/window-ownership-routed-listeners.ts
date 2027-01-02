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
import { translate } from '@/i18n/i18n'
import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'
import type { WindowWorkspaceRef } from '../../../../shared/window-ownership/window-claims'
import type {
  OwnershipAgentLaunchRequest,
  OwnershipNotesSendTargetsQuery,
  OwnershipSendNotesToAgentRequest
} from '../../../../shared/window-ownership/window-ownership-contracts'
import type { createOwnerWindowAgentLaunchHandler } from './window-ownership-agent-launch-listener'

let latestWindowInputOrder = 0
let latestRoutedForegroundOrder = 0
let recoveryVisible = false
let recoveryGeneration = 0
let activeRecoveryOwner: symbol | undefined
let recoveryOwner: symbol | undefined
const recoveryId = 'pending-bot-question-failed'

function clearRecovery(): void {
  if (recoveryVisible) {
    recoveryVisible = false
    recoveryOwner = undefined
    recoveryGeneration++
    toast.dismiss(recoveryId)
  }
}

function showQuestionRecovery(owner: symbol | undefined): void {
  if (recoveryVisible) {
    recoveryOwner = owner
    return
  }
  recoveryVisible = true
  recoveryOwner = owner
  const generation = ++recoveryGeneration
  const retire = (): void => {
    if (recoveryGeneration === generation) {
      recoveryVisible = false
      recoveryOwner = undefined
    }
  }
  toast.info(translate('bots.items.ask.showInChat', 'Show in chat'), {
    id: recoveryId,
    description: translate('auto.store.slices.runtime.status.tryAgain', 'Try again'),
    onDismiss: retire,
    onAutoClose: retire
  })
}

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
  const owner = Symbol('bot-open listener')
  activeRecoveryOwner = owner
  const stopRecoveryWatch = subscribeOpenRecoverySupersession(clearRecovery)
  unsubs.push(() => {
    active = false
    if (activeRecoveryOwner === owner) {
      activeRecoveryOwner = undefined
    }
    if (recoveryOwner === owner || recoveryOwner === undefined) {
      clearRecovery()
    }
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
  const applyBotOpen = (
    request: BotOpenRequest,
    openOrder: number,
    receivedAt: number,
    revision: number
  ): void => {
    const { target } = request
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
          showQuestionRecovery(activeRecoveryOwner)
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
        const order = takeLinkOpenOrder()
        if (
          request.target.kind !== 'item' &&
          (request.target.kind !== 'web' || !request.target.background)
        ) {
          latestRoutedForegroundOrder = order
          supersedeOpenRecovery()
        }
        const open: Open = [request, order, Date.now(), openRecoveryRevision()]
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
          if (target.kind === 'chat' && target.question && !pending.reviewId) {
            if (latestRoutedForegroundOrder > pendingOrder) {
              return
            }
            if (
              !active ||
              latestWindowInputOrder > pendingOrder ||
              openRecoveryRevision() !== pendingRevision
            ) {
              showQuestionRecovery(active ? owner : activeRecoveryOwner)
              return
            }
          }
          applyBotOpen(pending, pendingOrder, pendingAt, openRecoveryRevision())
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
