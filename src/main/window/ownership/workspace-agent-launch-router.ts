import {
  REVIEW_OPEN_TIMEOUT_MS,
  workerReviewTabId
} from '#shared/window-ownership/window-ownership-agent-launch'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import {
  OWNERSHIP_LAUNCH_AGENT_CHANNEL,
  type OwnershipAgentLaunchAck,
  type OwnershipAgentLaunchFailureCode,
  type OwnershipAgentLaunchRequest,
  type OwnershipAgentLaunchResult
} from '../../../shared/window-ownership/window-ownership-contracts'
import { errorMessage } from '../../../shared/errors/error-message'

export const DEFAULT_LAUNCH_READY_TIMEOUT_MS = 10_000
export const DEFAULT_LAUNCH_DELIVERY_TIMEOUT_MS = 15_000
export const DEFAULT_LAUNCH_MAX_ATTEMPTS = 4
export const MAX_SETTLED_LAUNCH_REQUESTS = 512

export type WorkspaceAgentLaunchTargetWindow = {
  readonly webContentsId: number
  readonly isDestroyed: () => boolean
  readonly send: (channel: string, payload: OwnershipAgentLaunchRequest) => void
  readonly onceGone: (listener: () => void) => () => void
}

export type WorkspaceAgentLaunchRouterDeps = {
  readonly ownerOf: (ws: WorkspaceIdentity, tabId?: string) => string
  readonly isWindowClosing: (windowKey: string) => boolean
  readonly waitForOwnershipSettled: () => Promise<void>
  readonly resolveWindow: (windowKey: string) => WorkspaceAgentLaunchTargetWindow | null
  readonly openMainWindow?: () => Promise<boolean>
  readonly waitUntilWindowReady: (windowKey: string, timeoutMs: number) => Promise<boolean>
  readonly readyTimeoutMs?: number
  readonly deliveryTimeoutMs?: number
  readonly maxAttempts?: number
  readonly maxSettledEntries?: number
}

type DeliveryAttemptOutcome =
  | { readonly kind: 'ack'; readonly ack: OwnershipAgentLaunchAck }
  | { readonly kind: 'gone' }
  | { readonly kind: 'timeout' }

type PendingAck = {
  readonly webContentsId: number
  readonly settle: (outcome: DeliveryAttemptOutcome) => void
}

export type WorkspaceAgentLaunchRouter = {
  dispatch(request: OwnershipAgentLaunchRequest): Promise<OwnershipAgentLaunchResult>
  handleRendererReply(senderWebContentsId: number, ack: OwnershipAgentLaunchAck): void
  dispose(): void
}

function nextMicrotask(): Promise<void> {
  return new Promise((resolve) => queueMicrotask(resolve))
}

export function createWorkspaceAgentLaunchRouter(
  deps: WorkspaceAgentLaunchRouterDeps
): WorkspaceAgentLaunchRouter {
  const readyTimeoutMs = deps.readyTimeoutMs ?? DEFAULT_LAUNCH_READY_TIMEOUT_MS
  const deliveryTimeoutMs = deps.deliveryTimeoutMs ?? DEFAULT_LAUNCH_DELIVERY_TIMEOUT_MS
  const maxAttempts = Math.max(1, deps.maxAttempts ?? DEFAULT_LAUNCH_MAX_ATTEMPTS)
  const maxSettledEntries = Math.max(1, deps.maxSettledEntries ?? MAX_SETTLED_LAUNCH_REQUESTS)

  const settledSuccesses = new Map<string, Extract<OwnershipAgentLaunchResult, { ok: true }>>()
  const inFlight = new Map<string, Promise<OwnershipAgentLaunchResult>>()
  const pendingAcks = new Map<string, PendingAck>()
  let disposed = false

  const rememberSuccess = (
    requestId: string,
    result: Extract<OwnershipAgentLaunchResult, { ok: true }>
  ): void => {
    settledSuccesses.delete(requestId)
    settledSuccesses.set(requestId, result)
    while (settledSuccesses.size > maxSettledEntries) {
      const oldest = settledSuccesses.keys().next().value
      if (oldest === undefined) {
        break
      }
      settledSuccesses.delete(oldest)
    }
  }

  const deliverToWindow = (
    target: WorkspaceAgentLaunchTargetWindow,
    request: OwnershipAgentLaunchRequest
  ): Promise<DeliveryAttemptOutcome> => {
    if (disposed || target.isDestroyed()) {
      return Promise.resolve({ kind: 'gone' })
    }
    return new Promise<DeliveryAttemptOutcome>((resolve) => {
      let done = false
      const cleanup = (): void => {
        clearTimeout(timer)
        unsubscribeGone()
        if (pendingAcks.get(request.requestId)?.settle === settle) {
          pendingAcks.delete(request.requestId)
        }
      }
      const settle = (outcome: DeliveryAttemptOutcome): void => {
        if (done) {
          return
        }
        done = true
        cleanup()
        resolve(outcome)
      }
      const unsubscribeGone = target.onceGone(() => settle({ kind: 'gone' }))
      // Reviews await the chat open after the normal workspace load and delivery.
      const budget = deliveryTimeoutMs + (workerReviewTabId(request) ? REVIEW_OPEN_TIMEOUT_MS : 0)
      const timer = setTimeout(() => settle({ kind: 'timeout' }), budget)
      timer.unref?.()
      pendingAcks.set(request.requestId, { webContentsId: target.webContentsId, settle })
      try {
        target.send(OWNERSHIP_LAUNCH_AGENT_CHANNEL, request)
      } catch {
        settle({ kind: 'gone' })
      }
    })
  }

  const settleOwnershipAfterCloseOrMove = async (): Promise<void> => {
    // Allow sibling 'closed' listeners (e.g. handleWindowUnregistered) to enqueue their transfer first.
    await nextMicrotask()
    await deps.waitForOwnershipSettled()
  }

  const runDispatch = async (
    request: OwnershipAgentLaunchRequest
  ): Promise<OwnershipAgentLaunchResult> => {
    const ws = workspaceIdentityOf(request.workspace.hostId, request.workspace.workspaceKey)
    const tabId = workerReviewTabId(request)
    const owner = () => deps.ownerOf(ws, tabId)
    let lastCode: OwnershipAgentLaunchFailureCode = 'owner_unavailable'
    let lastWindowKey: string | undefined
    let lastMessage: string | undefined

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (disposed) {
        return { ok: false, code: 'owner_unavailable' }
      }
      await deps.waitForOwnershipSettled()
      const ownerKey = owner()
      lastWindowKey = ownerKey

      if (deps.isWindowClosing(ownerKey)) {
        lastCode = 'window_closed'
        await settleOwnershipAfterCloseOrMove()
        continue
      }

      let target = deps.resolveWindow(ownerKey)
      if (!target && ownerKey === MAIN_WINDOW_KEY && deps.openMainWindow) {
        try {
          const opened = await deps.openMainWindow()
          if (opened) {
            target = deps.resolveWindow(MAIN_WINDOW_KEY)
          }
        } catch (error) {
          lastCode = 'owner_unavailable'
          lastMessage = errorMessage(error)
          return { ok: false, code: lastCode, windowKey: ownerKey, message: lastMessage }
        }
      }
      if (!target || target.isDestroyed()) {
        lastCode = 'owner_unavailable'
        await settleOwnershipAfterCloseOrMove()
        if (owner() !== ownerKey) {
          continue
        }
        return { ok: false, code: 'owner_unavailable', windowKey: ownerKey }
      }

      const ready = await deps.waitUntilWindowReady(ownerKey, readyTimeoutMs)
      if (!ready) {
        const gone = target.isDestroyed()
        lastCode = gone ? 'window_closed' : 'timeout'
        await settleOwnershipAfterCloseOrMove()
        if (owner() !== ownerKey || deps.isWindowClosing(ownerKey)) {
          continue
        }
        return { ok: false, code: lastCode, windowKey: ownerKey }
      }

      // Re-check ownership right before sending in case a claim/close committed while waiting for readiness.
      const currentOwner = owner()
      if (currentOwner !== ownerKey || deps.isWindowClosing(ownerKey)) {
        lastCode = deps.isWindowClosing(ownerKey) ? 'window_closed' : 'not_owner'
        continue
      }
      const liveTarget = deps.resolveWindow(ownerKey)
      if (!liveTarget || liveTarget.isDestroyed()) {
        lastCode = 'window_closed'
        await settleOwnershipAfterCloseOrMove()
        if (owner() !== ownerKey) {
          continue
        }
        return { ok: false, code: 'window_closed', windowKey: ownerKey }
      }

      const outcome = await deliverToWindow(liveTarget, request)
      if (outcome.kind === 'ack') {
        if (outcome.ack.ok) {
          const success: Extract<OwnershipAgentLaunchResult, { ok: true }> = {
            ok: true,
            windowKey: ownerKey,
            ...(outcome.ack.alreadyHandled ? { alreadyHandled: true } : {})
          }
          rememberSuccess(request.requestId, { ok: true, windowKey: ownerKey })
          return success
        }
        if (outcome.ack.code === 'not_owner') {
          lastCode = 'not_owner'
          lastMessage = outcome.ack.message
          await settleOwnershipAfterCloseOrMove()
          continue
        }
        return {
          ok: false,
          code: 'launch_failed',
          windowKey: ownerKey,
          ...(outcome.ack.message ? { message: outcome.ack.message } : {})
        }
      }

      if (outcome.kind === 'timeout') {
        // Never retry after a timeout: the target may have already started the agent before replying.
        return { ok: false, code: 'timeout', windowKey: ownerKey }
      }

      // Target window closed or crashed before acknowledging: re-route if ownership moved to a new owner.
      lastCode = 'window_closed'
      await settleOwnershipAfterCloseOrMove()
      if (owner() !== ownerKey) {
        continue
      }
      return { ok: false, code: 'window_closed', windowKey: ownerKey }
    }

    return {
      ok: false,
      code: lastCode,
      ...(lastWindowKey ? { windowKey: lastWindowKey } : {}),
      ...(lastMessage ? { message: lastMessage } : {})
    }
  }

  return {
    dispatch(request) {
      const prior = settledSuccesses.get(request.requestId)
      if (prior) {
        return Promise.resolve({ ...prior, alreadyHandled: true })
      }
      const existing = inFlight.get(request.requestId)
      if (existing) {
        return existing
      }
      const promise = runDispatch(request).finally(() => {
        if (inFlight.get(request.requestId) === promise) {
          inFlight.delete(request.requestId)
        }
      })
      inFlight.set(request.requestId, promise)
      return promise
    },
    handleRendererReply(senderWebContentsId, ack) {
      const pending = pendingAcks.get(ack.requestId)
      if (!pending || pending.webContentsId !== senderWebContentsId) {
        return
      }
      pending.settle({ kind: 'ack', ack })
    },
    dispose() {
      disposed = true
      for (const pending of pendingAcks.values()) {
        pending.settle({ kind: 'gone' })
      }
      pendingAcks.clear()
    }
  }
}
