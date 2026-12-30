import { randomUUID } from 'node:crypto'
import {
  workspaceIdentityOf,
  type WindowOwnershipSnapshot,
  type WindowWorkspaceRef,
  type WorkspaceIdentity
} from '#shared/window-ownership/window-claims'
import {
  OWNERSHIP_NOTES_SEND_TARGETS_REQUEST_CHANNEL,
  OWNERSHIP_SEND_NOTES_TO_AGENT_REQUEST_CHANNEL,
  type CrossWindowNotesSendTarget,
  type OwnershipNotesSendTargetsQuery,
  type OwnershipNotesSendTargetsReply,
  type OwnershipSendNotesSettledNotice,
  type OwnershipSendNotesToAgentInput,
  type OwnershipSendNotesToAgentReply,
  type OwnershipSendNotesToAgentRequest,
  type OwnershipSendNotesToAgentResult,
  type WindowLocalNotesSendTarget
} from '#shared/window-ownership/window-ownership-notes-send'

const TARGETS_QUERY_TIMEOUT_MS = 2_000
// Exceeds the 30s structured-send budget so normal deliveries settle directly.
const NOTES_SEND_TIMEOUT_MS = 45_000
const LATE_SEND_SETTLE_GRACE_MS = 60_000

export type WorkspaceNotesSendTargetWindow = {
  readonly webContentsId: number
  readonly isDestroyed: () => boolean
  readonly send: (channel: string, payload: unknown) => void
  readonly onceGone: (listener: () => void) => () => void
}

export type WorkspaceNotesSendRouterDeps = {
  readonly ownerOf: (ws: WorkspaceIdentity) => string
  readonly claimsSnapshot: () => Promise<WindowOwnershipSnapshot> | WindowOwnershipSnapshot
  readonly resolveWindow: (windowKey: string) => WorkspaceNotesSendTargetWindow | null
  readonly notifyLateSendSettled?: (
    askingWindowKey: string,
    notice: OwnershipSendNotesSettledNotice
  ) => void
  readonly targetsTimeoutMs?: number
  readonly sendTimeoutMs?: number
  readonly lateSendGraceMs?: number
}

type PendingRequest<T> = {
  readonly webContentsId: number
  readonly settle: (value: T) => void
}

type LateSendEntry = {
  readonly askingWindowKey: string
  readonly targetWebContentsId: number
  readonly timer: ReturnType<typeof setTimeout>
}

export type WorkspaceNotesSendRouter = {
  listTargets(
    askingWindowKey: string,
    workspace: WindowWorkspaceRef
  ): Promise<CrossWindowNotesSendTarget[]>
  sendNotes(
    askingWindowKey: string,
    input: OwnershipSendNotesToAgentInput
  ): Promise<OwnershipSendNotesToAgentResult>
  handleTargetsReply(senderWebContentsId: number, reply: OwnershipNotesSendTargetsReply): void
  handleSendReply(senderWebContentsId: number, reply: OwnershipSendNotesToAgentReply): void
  dispose(): void
}

export function createWorkspaceNotesSendRouter(
  deps: WorkspaceNotesSendRouterDeps
): WorkspaceNotesSendRouter {
  const targetsTimeoutMs = deps.targetsTimeoutMs ?? TARGETS_QUERY_TIMEOUT_MS
  const sendTimeoutMs = deps.sendTimeoutMs ?? NOTES_SEND_TIMEOUT_MS
  const lateSendGraceMs = deps.lateSendGraceMs ?? LATE_SEND_SETTLE_GRACE_MS
  const pendingTargets = new Map<string, PendingRequest<readonly WindowLocalNotesSendTarget[]>>()
  const pendingSends = new Map<string, PendingRequest<OwnershipSendNotesToAgentResult>>()
  const lateSendSettles = new Map<string, LateSendEntry>()
  let disposed = false

  const rememberLateSend = (
    requestId: string,
    askingWindowKey: string,
    targetWebContentsId: number
  ): void => {
    const existing = lateSendSettles.get(requestId)
    if (existing) {
      clearTimeout(existing.timer)
    }
    const timer = setTimeout(() => {
      lateSendSettles.delete(requestId)
    }, lateSendGraceMs)
    timer.unref?.()
    lateSendSettles.set(requestId, { askingWindowKey, targetWebContentsId, timer })
  }

  const siblingWindowKeysFor = async (
    askingWindowKey: string,
    workspace: WindowWorkspaceRef
  ): Promise<string[]> => {
    const ws = workspaceIdentityOf(workspace.hostId, workspace.workspaceKey)
    const keys = new Set<string>([deps.ownerOf(ws)])
    const snapshot = await deps.claimsSnapshot()
    for (const split of snapshot.splitByWorkspace?.[ws] ?? []) {
      keys.add(split.windowKey)
    }
    keys.delete(askingWindowKey)
    return [...keys]
  }

  const requestFromWindow = <T>(options: {
    readonly pendingMap: Map<string, PendingRequest<T>>
    readonly target: WorkspaceNotesSendTargetWindow
    readonly channel: string
    readonly requestId: string
    readonly payload: unknown
    readonly timeoutMs: number
    readonly fallback: T
    readonly timeoutFallback?: T
    readonly onTimeout?: () => void
  }): Promise<T> => {
    const { pendingMap, target, channel, requestId, payload, timeoutMs, fallback } = options
    if (disposed || target.isDestroyed()) {
      return Promise.resolve(fallback)
    }
    return new Promise<T>((resolve) => {
      let done = false
      const cleanup = (): void => {
        clearTimeout(timer)
        unsubscribeGone()
        if (pendingMap.get(requestId)?.settle === settle) {
          pendingMap.delete(requestId)
        }
      }
      const settle = (value: T): void => {
        if (done) {
          return
        }
        done = true
        cleanup()
        resolve(value)
      }
      const unsubscribeGone = target.onceGone(() => settle(fallback))
      const timer = setTimeout(() => {
        options.onTimeout?.()
        settle(options.timeoutFallback ?? fallback)
      }, timeoutMs)
      timer.unref?.()
      pendingMap.set(requestId, { webContentsId: target.webContentsId, settle })
      try {
        target.send(channel, payload)
      } catch {
        settle(fallback)
      }
    })
  }

  return {
    async listTargets(askingWindowKey, workspace) {
      if (disposed) {
        return []
      }
      const siblingKeys = await siblingWindowKeysFor(askingWindowKey, workspace)
      if (siblingKeys.length === 0) {
        return []
      }
      const perWindow = await Promise.all(
        siblingKeys.map(async (windowKey): Promise<CrossWindowNotesSendTarget[]> => {
          const target = deps.resolveWindow(windowKey)
          if (!target || target.isDestroyed()) {
            return []
          }
          const requestId = randomUUID()
          const query: OwnershipNotesSendTargetsQuery = { requestId, workspace }
          const targets = await requestFromWindow<readonly WindowLocalNotesSendTarget[]>({
            pendingMap: pendingTargets,
            target,
            channel: OWNERSHIP_NOTES_SEND_TARGETS_REQUEST_CHANNEL,
            requestId,
            payload: query,
            timeoutMs: targetsTimeoutMs,
            fallback: []
          })
          return targets.map((entry) => ({ ...entry, windowKey }))
        })
      )
      return perWindow.flat()
    },

    async sendNotes(askingWindowKey, input) {
      if (disposed) {
        return { status: 'status-unavailable', code: 'router-disposed' }
      }
      const siblingKeys = await siblingWindowKeysFor(askingWindowKey, input.workspace)
      const preferredKey = siblingKeys.includes(input.windowKey) ? input.windowKey : siblingKeys[0]
      if (!preferredKey) {
        return { status: 'not-writable', code: 'target-window-unavailable' }
      }
      let target = deps.resolveWindow(preferredKey)
      if (!target || target.isDestroyed()) {
        const wsOwner = deps.ownerOf(
          workspaceIdentityOf(input.workspace.hostId, input.workspace.workspaceKey)
        )
        if (wsOwner !== askingWindowKey && wsOwner !== preferredKey) {
          target = deps.resolveWindow(wsOwner)
        }
      }
      if (!target || target.isDestroyed()) {
        return { status: 'not-writable', code: 'target-window-unavailable' }
      }
      const requestId = randomUUID()
      const request: OwnershipSendNotesToAgentRequest = { ...input, requestId }
      return await requestFromWindow<OwnershipSendNotesToAgentResult>({
        pendingMap: pendingSends,
        target,
        channel: OWNERSHIP_SEND_NOTES_TO_AGENT_REQUEST_CHANNEL,
        requestId,
        payload: request,
        timeoutMs: sendTimeoutMs,
        fallback: { status: 'unconfirmed', code: 'target-window-gone' },
        timeoutFallback: {
          status: 'unconfirmed',
          code: 'cross-window-send-timeout',
          deliveryId: requestId
        },
        onTimeout: () => {
          rememberLateSend(requestId, askingWindowKey, target.webContentsId)
        }
      })
    },

    handleTargetsReply(senderWebContentsId, reply) {
      const pending = pendingTargets.get(reply.requestId)
      if (!pending || pending.webContentsId !== senderWebContentsId) {
        return
      }
      pending.settle(reply.targets)
    },

    handleSendReply(senderWebContentsId, reply) {
      const pending = pendingSends.get(reply.requestId)
      if (pending) {
        if (pending.webContentsId !== senderWebContentsId) {
          return
        }
        pending.settle(reply.result)
        return
      }
      const late = lateSendSettles.get(reply.requestId)
      if (!late || late.targetWebContentsId !== senderWebContentsId) {
        return
      }
      clearTimeout(late.timer)
      lateSendSettles.delete(reply.requestId)
      deps.notifyLateSendSettled?.(late.askingWindowKey, {
        deliveryId: reply.requestId,
        result: reply.result
      })
    },

    dispose() {
      disposed = true
      for (const pending of pendingTargets.values()) {
        pending.settle([])
      }
      pendingTargets.clear()
      for (const pending of pendingSends.values()) {
        pending.settle({ status: 'status-unavailable', code: 'router-disposed' })
      }
      pendingSends.clear()
      for (const late of lateSendSettles.values()) {
        clearTimeout(late.timer)
      }
      lateSendSettles.clear()
    }
  }
}
