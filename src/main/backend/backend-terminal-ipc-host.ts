import { resumeSyntheticTitleSpinnerTimer } from '../startup/main-window/synthetic-title-runtime'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { RuntimeSystemAppearancePort } from '../host/runtime-desktop-host-ports'
import { broadcastToAllWindows } from '../host/full-window-broadcast-port'
import type { BackendDocumentDirect } from './backend-document-peers'
import type { IPtyProvider } from '../providers/pty/provider-contract'
import type { PtyIpcSession } from '../ipc/pty/session'
import { BackendAdoptedPtys, type BackendAdoptedPtyHooks } from './backend-adopted-ptys'
import {
  BackendTerminalDocumentRegistry,
  sendTerminalSideEffects
} from './backend-terminal-document-registry'
import type {
  BackendRuntimeCoreIpcHostParams,
  BackendRuntimeTerminalInvokeParams,
  BackendRuntimeTerminalNotifyParams
} from '#shared/backend/backend-runtime-contract'
import { createBackendSyntheticSenderRegistry } from './backend-core-ipc-host'
import {
  setPtyHostBindings,
  type PtyRendererDelivery,
  type PtyIpcEvent,
  type PtyIpcSurface,
  type PtyWebContents
} from '../runtime/terminal/pty/pty-host-bindings'
import {
  createRuntimeTerminalFitHandlers,
  type RuntimeTerminalFitHandlers
} from '../ipc/runtime-terminal-fit-handlers'
import {
  setRuntimeDesktopSurface,
  type RuntimeDesktopSurface
} from '../runtime/construction/runtime-desktop-surface'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  ConversationReferencePageSchema,
  ConversationReferenceSchema
} from '#shared/conversation-reference'

export type BackendDesktopWindowSurface = Partial<RuntimeDesktopSurface> & {
  isWindowVisible?: (key: string) => boolean
}

type PtyInvokeListener = Parameters<PtyIpcSurface['handle']>[1]
type PtyOnListener = Parameters<PtyIpcSurface['on']>[1]
type Direct = Required<BackendDocumentDirect>

export type BackendTerminalIpcHost = {
  deliverBell(ptyId: string, emit: () => void): boolean
  isVisible(window: PtyRendererDelivery): boolean
  getSettings(): Pick<GlobalSettings, 'terminalMainSideEffectAuthority'> | undefined
  direct: Direct
  desktopTerminal: {
    systemAppearance?: RuntimeSystemAppearancePort
    onInstalled(session: PtyIpcSession, hooks?: BackendAdoptedPtyHooks): void
    onRuntimePtyAttached(
      id: string,
      incarnationId: string | undefined,
      provider: IPtyProvider
    ): void
    sendTerminalSideEffects: typeof sendTerminalSideEffects
  }
  attachRuntime(runtime: OrcaRuntimeService): void
  setWindowSurface(surface: BackendDesktopWindowSurface | null): void
  invoke(params: BackendRuntimeTerminalInvokeParams, signal: AbortSignal): Promise<unknown>
  notify(params: BackendRuntimeTerminalNotifyParams): void
  cleanupSender(senderId: number): void
  syntheticSenderCount(): number
  dispose(): void
}

/**
 * Captures the backend utility process's PTY IPC registrations behind `setPtyHostBindings`
 * and dispatches Row 5 terminal identity, spawn/attach, inspection and restoration calls.
 */
export function createBackendTerminalIpcHost(
  notices: Pick<
    RuntimeDesktopSurface,
    'showNotification' | 'removeNotifications' | 'requestDesktopAway' | 'translateNotification'
  > = { showNotification: () => false },
  callHost?: (params: BackendRuntimeCoreIpcHostParams, signal?: AbortSignal) => Promise<unknown>
): BackendTerminalIpcHost {
  const invokeHandlers = new Map<string, PtyInvokeListener>()
  const onListeners = new Map<string, PtyOnListener[]>()
  const syntheticSenders = createBackendSyntheticSenderRegistry()
  const admittedResourceViewCounts = new Map<number, number>()
  const activeResourceViewRevokers = new Map<number, Set<() => void>>()
  const activeWorkCancellations = new Set<() => void>()
  let terminalFitHandlers: RuntimeTerminalFitHandlers | null = null
  let disposed = false

  const ipcSurface: PtyIpcSurface = {
    handle(channel, listener) {
      invokeHandlers.set(channel, listener)
    },
    on(channel, listener) {
      const existing = onListeners.get(channel)
      if (existing) {
        existing.push(listener)
      } else {
        onListeners.set(channel, [listener])
      }
    },
    removeHandler(channel) {
      invokeHandlers.delete(channel)
    },
    removeAllListeners(channel) {
      onListeners.delete(channel)
    }
  }

  let sendingBell: string | undefined
  let documents: BackendTerminalDocumentRegistry | undefined
  let adopted: BackendAdoptedPtys | undefined
  let windowSurface: BackendDesktopWindowSurface | null = null
  setPtyHostBindings({
    ipc: ipcSurface,
    windowKeyOfSender: (sender) => documents?.windowKeyOfSender(sender) ?? null,
    resolveFullTrustWindowOfSender: (sender) =>
      documents?.resolveFullTrustWindowOfSender(sender) ?? null
  })
  setRuntimeDesktopSurface({
    sendToRenderers: broadcastToAllWindows,
    ...notices,
    hasWindow: (id) => windowSurface?.hasWindow?.(id) ?? false,
    hasLiveRenderer: (id) => windowSurface?.hasLiveRenderer?.(id) ?? false,
    sendToWindow: (id, ch, payload) => windowSurface?.sendToWindow?.(id, ch, payload) ?? false,
    requestRenderer: (id, req) =>
      windowSurface?.requestRenderer?.(id, req) ??
      Promise.reject(new Error('No renderer window available')),
    windowIdOfKey: (key) => windowSurface?.windowIdOfKey?.(key) ?? null,
    rendererIdOfWindow: (id) => windowSurface?.rendererIdOfWindow?.(id) ?? null,
    isResourceViewVisible: (rendererId) => (admittedResourceViewCounts.get(rendererId) ?? 0) > 0,
    ...(callHost
      ? {
          forwardConversationReference: (method, request, options) =>
            callHost(
              {
                op: 'conversationReference',
                method,
                request,
                ...(options?.ownWslHostsOnly ? { options: { ownWslHostsOnly: true } } : {})
              },
              options?.signal
            ).then((result) => ConversationReferencePageSchema.parse(result)),
          forwardConversationReferenceCreate: (request, options) =>
            callHost(
              {
                op: 'conversationReference',
                method: 'conversation.createReference',
                request,
                ...(options?.ownWslHostsOnly ? { options: { ownWslHostsOnly: true } } : {})
              },
              options?.signal
            ).then((result) => ConversationReferenceSchema.parse(result))
        }
      : {})
  })

  const createSyntheticEvent = (
    sender: PtyWebContents,
    isMainWindow?: boolean
  ): PtyIpcEvent & { trustedMainWindow?: boolean } => ({
    sender,
    ...(isMainWindow ? { trustedMainWindow: true } : {})
  })

  const dispatchNotify = (channel: string, sender: PtyWebContents, args: unknown[]): void => {
    const listeners = onListeners.get(channel)
    if (!listeners?.length) {
      return
    }
    const event = createSyntheticEvent(sender)
    for (const listener of listeners.slice()) {
      listener(event, ...args)
    }
  }

  const revokeAllResourceViewsForSender = (senderId: number): void => {
    const revokers = activeResourceViewRevokers.get(senderId)
    if (!revokers) {
      return
    }
    for (const revoke of revokers) {
      revoke()
    }
    activeResourceViewRevokers.delete(senderId)
  }

  const cleanupSender = (senderId: number): void => {
    revokeAllResourceViewsForSender(senderId)
    syntheticSenders.cleanup(senderId)
  }

  return {
    deliverBell(ptyId, emit) {
      // The tracker flushes synchronously, but it catches failed port sends.
      sendingBell = ptyId
      try {
        emit()
      } catch {
        // The legacy pty:data copy can throw after the tracker already reported delivery.
      }
      const delivered = sendingBell === undefined
      sendingBell = undefined
      return delivered
    },
    isVisible(window) {
      const key = documents?.windowKeyOfSender(window.webContents)
      return !!key && !!windowSurface?.isWindowVisible?.(key)
    },
    getSettings: () => documents?.getSettings(),
    desktopTerminal: {
      sendTerminalSideEffects(batch) {
        const sent = sendTerminalSideEffects(batch)
        if (
          sent &&
          sendingBell === batch.ptyId &&
          batch.facts.some((fact) => fact.kind === 'bell')
        ) {
          sendingBell = undefined
        }
        return sent
      },
      onInstalled(session, hooks) {
        adopted?.dispose()
        adopted =
          session.runtime && hooks
            ? new BackendAdoptedPtys(session.runtime, session.store, hooks, (id, key) =>
                Boolean(documents?.isHeldBy(id, key))
              )
            : undefined
        documents = new BackendTerminalDocumentRegistry(session, adopted)
      },
      onRuntimePtyAttached(id, incarnationId, provider) {
        adopted?.noteAttached(id, incarnationId, provider)
      }
    },
    direct: {
      onAdmit(binding, send) {
        documents?.admit(binding, send)
        resumeSyntheticTitleSpinnerTimer()
      },
      onRetire: (binding, reason) => documents?.onRetire(binding, reason),
      closeRetired: (id) => documents?.closeRetired(id),
      onStream(binding, frame) {
        const sender = documents?.sender(binding.webContentsId, binding)
        if (frame.t !== 'pty' || !sender) {
          return
        }
        const listeners = onListeners.get(frame.c)
        if (!listeners) {
          return
        }
        const event = createSyntheticEvent(sender)
        for (const listener of listeners) {
          listener(event, frame.p)
        }
      },
      async invoke(binding, method, params, signal) {
        const sender = documents?.sender(binding.webContentsId, binding)
        const handler = invokeHandlers.get(method)
        if (!sender || !method.startsWith('pty:') || !handler || signal.aborted) {
          throw new Error('Terminal operation is unavailable.')
        }
        if (
          method === 'pty:kill' &&
          typeof params === 'object' &&
          params !== null &&
          'quitBackendIncarnation' in params &&
          params.quitBackendIncarnation !== binding.incarnation
        ) {
          return false
        }
        return handler(createSyntheticEvent(sender, binding.windowKey === 'main'), params)
      }
    },
    attachRuntime(runtime: OrcaRuntimeService): void {
      if (documents) {
        runtime.parts.window.windowOwnership.setPorts({ ptys: documents })
      }
      terminalFitHandlers = createRuntimeTerminalFitHandlers(runtime.parts.views)
    },
    setWindowSurface(surface: BackendDesktopWindowSurface | null): void {
      windowSurface = disposed ? null : surface
    },

    async invoke(params, signal): Promise<unknown> {
      if (disposed) {
        throw new Error('Backend terminal IPC host is disposed.')
      }
      if (signal.aborted) {
        throw signal.reason instanceof Error
          ? signal.reason
          : new Error('Terminal IPC call aborted')
      }
      if (params.channel === 'runtime:getTerminalFitOverrides') {
        if (!terminalFitHandlers) {
          throw new Error('Backend runtime is not ready.')
        }
        return terminalFitHandlers.getTerminalFitOverrides()
      }
      if (params.channel === 'runtime:getTerminalDrivers') {
        if (!terminalFitHandlers) {
          throw new Error('Backend runtime is not ready.')
        }
        return terminalFitHandlers.getTerminalDrivers()
      }
      if (params.channel === 'runtime:restoreTerminalFit') {
        if (!terminalFitHandlers) {
          throw new Error('Backend runtime is not ready.')
        }
        const first = params.args[0]
        const ptyId =
          typeof first === 'object' &&
          first !== null &&
          'ptyId' in first &&
          typeof first.ptyId === 'string'
            ? first.ptyId
            : ''
        return terminalFitHandlers.restoreTerminalFit({ ptyId })
      }

      const handler = invokeHandlers.get(params.channel)
      if (!handler) {
        throw new Error(`Backend terminal IPC handler is not registered: ${params.channel}`)
      }

      const admitResourceView =
        params.channel === 'pty:listSessions' && params.resourceViewVisible === true
      let admitted = false
      const revokeAdmission = (): void => {
        if (!admitted) {
          return
        }
        admitted = false
        const remaining = (admittedResourceViewCounts.get(params.senderId) ?? 1) - 1
        if (remaining <= 0) {
          admittedResourceViewCounts.delete(params.senderId)
        } else {
          admittedResourceViewCounts.set(params.senderId, remaining)
        }
        const set = activeResourceViewRevokers.get(params.senderId)
        set?.delete(revokeAdmission)
        if (set?.size === 0) {
          activeResourceViewRevokers.delete(params.senderId)
        }
      }
      if (admitResourceView) {
        admitted = true
        admittedResourceViewCounts.set(
          params.senderId,
          (admittedResourceViewCounts.get(params.senderId) ?? 0) + 1
        )
        let set = activeResourceViewRevokers.get(params.senderId)
        if (!set) {
          set = new Set()
          activeResourceViewRevokers.set(params.senderId, set)
        }
        set.add(revokeAdmission)
        signal.addEventListener('abort', revokeAdmission, { once: true })
      }

      // The control call can beat its window's terminal port to a replacement backend.
      let admittedSender = documents?.sender(params.senderId)
      if (
        !admittedSender &&
        documents &&
        (params.channel === 'pty:spawn' || params.channel === 'pty:attachPane')
      ) {
        await documents.whenAdmitted(params.senderId, signal)
        signal.throwIfAborted()
        if (disposed) {
          throw new Error('Backend terminal IPC host is disposed.')
        }
        admittedSender = documents.sender(params.senderId)
      }
      const sender = admittedSender ?? syntheticSenders.get(params.senderId)
      const inspectArg = params.args[0]
      const runningWorkCheckId =
        params.channel === 'pty:inspectProcess' &&
        typeof inspectArg === 'object' &&
        inspectArg !== null &&
        'runningWorkCheckId' in inspectArg &&
        typeof inspectArg.runningWorkCheckId === 'string'
          ? inspectArg.runningWorkCheckId
          : null

      const onAbort =
        runningWorkCheckId !== null
          ? () => dispatchNotify('pty:cancelRunningWorkCheck', sender, [runningWorkCheckId])
          : undefined
      if (onAbort) {
        activeWorkCancellations.add(onAbort)
        signal.addEventListener('abort', onAbort, { once: true })
      }

      try {
        const event = createSyntheticEvent(sender, params.isMainWindow)
        return await handler(event, ...params.args)
      } finally {
        if (onAbort) {
          signal.removeEventListener('abort', onAbort)
          activeWorkCancellations.delete(onAbort)
        }
        if (admitResourceView) {
          signal.removeEventListener('abort', revokeAdmission)
          revokeAdmission()
        }
      }
    },

    notify(params): void {
      if (disposed) {
        return
      }
      const sender =
        documents?.sender(params.senderId) ??
        syntheticSenders.getExistingOrEphemeral(params.senderId)
      dispatchNotify(params.channel, sender, params.args)
    },

    cleanupSender,

    syntheticSenderCount(): number {
      return syntheticSenders.count()
    },

    dispose(): void {
      if (disposed) {
        return
      }
      disposed = true
      for (const cancel of activeWorkCancellations) {
        cancel()
      }
      activeWorkCancellations.clear()
      for (const senderId of Array.from(activeResourceViewRevokers.keys())) {
        revokeAllResourceViewsForSender(senderId)
      }
      adopted?.dispose()
      adopted = undefined
      documents?.dispose()
      syntheticSenders.dispose()
      admittedResourceViewCounts.clear()
      invokeHandlers.clear()
      onListeners.clear()
      terminalFitHandlers = null
      windowSurface = null
      setPtyHostBindings({})
      setRuntimeDesktopSurface(null)
    }
  }
}
