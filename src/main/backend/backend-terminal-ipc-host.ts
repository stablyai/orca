import { EventEmitter } from 'node:events'
import type {
  BackendRuntimeTerminalInvokeParams,
  BackendRuntimeTerminalNotifyParams
} from '../../shared/backend/backend-runtime-contract'
import { setPtyHostBindings, type PtyIpcSurface } from '../ipc/pty/pty-host-bindings'
import {
  createRuntimeTerminalFitHandlers,
  type RuntimeTerminalFitHandlers
} from '../ipc/runtime-terminal-fit-handlers'
import { setRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

type PtyInvokeListener = Parameters<PtyIpcSurface['handle']>[1]
type PtyOnListener = Parameters<PtyIpcSurface['on']>[1]
type PtyInvokeEvent = Parameters<PtyInvokeListener>[0]
type PtyOnEvent = Parameters<PtyOnListener>[0]
type SyntheticSender = PtyInvokeEvent['sender']

type SyntheticSenderEntry = {
  emitter: EventEmitter
  sender: SyntheticSender
  destroyed: boolean
}

export type BackendTerminalIpcHost = {
  attachRuntime(runtime: OrcaRuntimeService): void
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
export function createBackendTerminalIpcHost(): BackendTerminalIpcHost {
  const invokeHandlers = new Map<string, PtyInvokeListener>()
  const onListeners = new Map<string, PtyOnListener[]>()
  const syntheticSenders = new Map<number, SyntheticSenderEntry>()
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

  setPtyHostBindings({ ipc: ipcSurface })
  setRuntimeDesktopSurface({
    showNotification: () => false,
    hasWindow: () => false,
    hasLiveRenderer: () => false,
    sendToWindow: () => false,
    requestRenderer: () => Promise.reject(new Error('No renderer window available')),
    isResourceViewVisible: (rendererId) => (admittedResourceViewCounts.get(rendererId) ?? 0) > 0
  })

  const createEphemeralSender = (senderId: number): SyntheticSender =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Notify handlers only read sender.id or ignore event; ephemeral proxy never allocates cached listeners.
    ({
      id: senderId,
      isDestroyed: () => true,
      on: () => undefined,
      once: () => undefined,
      off: () => undefined,
      removeListener: () => undefined
    }) as unknown as SyntheticSender

  const getSyntheticSender = (senderId: number): SyntheticSender => {
    const existing = syntheticSenders.get(senderId)
    if (existing && !existing.destroyed) {
      return existing.sender
    }
    const emitter = new EventEmitter()
    const entry: SyntheticSenderEntry = {
      emitter,
      destroyed: false,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Backend PTY handlers only read sender.id, isDestroyed(), and EventEmitter hooks via abortWhenRendererGone.
      sender: {
        id: senderId,
        isDestroyed: () => entry.destroyed,
        on: (event: string, listener: (...args: unknown[]) => void) => emitter.on(event, listener),
        once: (event: string, listener: (...args: unknown[]) => void) =>
          emitter.once(event, listener),
        off: (event: string, listener: (...args: unknown[]) => void) =>
          emitter.off(event, listener),
        removeListener: (event: string, listener: (...args: unknown[]) => void) =>
          emitter.removeListener(event, listener)
      } as unknown as SyntheticSender
    }
    syntheticSenders.set(senderId, entry)
    return entry.sender
  }

  const createSyntheticEvent = (
    sender: SyntheticSender,
    isMainWindow?: boolean
  ): PtyInvokeEvent & PtyOnEvent & { trustedMainWindow?: boolean } =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Synthetic event carries the validated sender proxy and trustedMainWindow flag for backend-hosted PTY handlers.
    ({
      sender,
      ...(isMainWindow ? { trustedMainWindow: true } : {})
    }) as unknown as PtyInvokeEvent & PtyOnEvent & { trustedMainWindow?: boolean }

  const dispatchNotify = (channel: string, senderId: number, args: unknown[]): void => {
    const listeners = onListeners.get(channel)
    if (!listeners?.length) {
      return
    }
    const existing = syntheticSenders.get(senderId)
    const sender =
      existing && !existing.destroyed ? existing.sender : createEphemeralSender(senderId)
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
    const entry = syntheticSenders.get(senderId)
    if (!entry) {
      return
    }
    syntheticSenders.delete(senderId)
    entry.destroyed = true
    entry.emitter.emit('destroyed')
    entry.emitter.removeAllListeners()
  }

  return {
    attachRuntime(runtime: OrcaRuntimeService): void {
      terminalFitHandlers = createRuntimeTerminalFitHandlers(runtime)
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
          ? () =>
              dispatchNotify('pty:cancelRunningWorkCheck', params.senderId, [runningWorkCheckId])
          : undefined
      if (onAbort) {
        activeWorkCancellations.add(onAbort)
        signal.addEventListener('abort', onAbort, { once: true })
      }

      try {
        const event = createSyntheticEvent(getSyntheticSender(params.senderId), params.isMainWindow)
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
      dispatchNotify(params.channel, params.senderId, params.args)
    },

    cleanupSender,

    syntheticSenderCount(): number {
      return syntheticSenders.size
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
      for (const senderId of Array.from(syntheticSenders.keys())) {
        cleanupSender(senderId)
      }
      admittedResourceViewCounts.clear()
      invokeHandlers.clear()
      onListeners.clear()
      terminalFitHandlers = null
      setPtyHostBindings({})
      setRuntimeDesktopSurface(null)
    }
  }
}
