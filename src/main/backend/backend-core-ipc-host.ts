import { EventEmitter } from 'node:events'
import {
  BACKEND_CORE_IPC_INVOKE_CHANNELS,
  type BackendCoreIpcInvokeChannel,
  type BackendRuntimeCoreIpcInvokeParams
} from '../../shared/backend/backend-runtime-contract'
import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'

type CoreIpcInvokeEvent = Parameters<IpcHandleListener>[0]
type SyntheticSender = CoreIpcInvokeEvent['sender']

type SyntheticSenderEntry = {
  emitter: EventEmitter
  sender: SyntheticSender
  destroyed: boolean
}

export type BackendSyntheticSenderRegistry = {
  get(senderId: number): SyntheticSender
  getExistingOrEphemeral(senderId: number): SyntheticSender
  cleanup(senderId: number): void
  count(): number
  dispose(): void
}

export function createBackendSyntheticSenderRegistry(options?: {
  send?: (senderId: number, channel: string, args: unknown[]) => void
}): BackendSyntheticSenderRegistry {
  const entries = new Map<number, SyntheticSenderEntry>()
  const sendToRenderer = options?.send

  const createEphemeral = (senderId: number): SyntheticSender =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Notify handlers only read sender.id or ignore event; ephemeral proxy never allocates cached listeners.
    ({
      id: senderId,
      isDestroyed: () => true,
      send: () => undefined,
      on: () => undefined,
      once: () => undefined,
      off: () => undefined,
      removeListener: () => undefined
    }) as unknown as SyntheticSender

  const cleanup = (senderId: number): void => {
    const entry = entries.get(senderId)
    if (!entry) {
      return
    }
    entries.delete(senderId)
    entry.destroyed = true
    entry.emitter.emit('destroyed')
    entry.emitter.removeAllListeners()
  }

  return {
    get(senderId: number): SyntheticSender {
      const existing = entries.get(senderId)
      if (existing && !existing.destroyed) {
        return existing.sender
      }
      const emitter = new EventEmitter()
      const entry: SyntheticSenderEntry = {
        emitter,
        destroyed: false,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Backend IPC handlers only read sender.id, isDestroyed(), send(), and EventEmitter hooks.
        sender: {
          id: senderId,
          isDestroyed: () => entry.destroyed,
          send: (channel: string, ...args: unknown[]) => {
            if (!entry.destroyed) {
              sendToRenderer?.(senderId, channel, args)
            }
          },
          on: (event: string, listener: (...args: unknown[]) => void) =>
            emitter.on(event, listener),
          once: (event: string, listener: (...args: unknown[]) => void) =>
            emitter.once(event, listener),
          off: (event: string, listener: (...args: unknown[]) => void) =>
            emitter.off(event, listener),
          removeListener: (event: string, listener: (...args: unknown[]) => void) =>
            emitter.removeListener(event, listener)
        } as unknown as SyntheticSender
      }
      entries.set(senderId, entry)
      return entry.sender
    },

    getExistingOrEphemeral(senderId: number): SyntheticSender {
      const existing = entries.get(senderId)
      return existing && !existing.destroyed ? existing.sender : createEphemeral(senderId)
    },
    cleanup,
    count: () => entries.size,
    dispose(): void {
      for (const senderId of Array.from(entries.keys())) {
        cleanup(senderId)
      }
    }
  }
}

/** Registers lazy IPC handlers onto an arbitrary registrar without importing Electron runtime APIs. */
export function registerLazyBackendIpcGroup(
  registrar: IpcHandleRegistrar,
  channels: readonly string[],
  load: (ipc: IpcHandleRegistrar) => Promise<void>
): void {
  let loadedHandlers: Map<string, IpcHandleListener> | null = null
  let loadingPromise: Promise<Map<string, IpcHandleListener>> | null = null

  const ensureLoaded = (): Promise<Map<string, IpcHandleListener>> => {
    if (loadedHandlers) {
      return Promise.resolve(loadedHandlers)
    }
    if (!loadingPromise) {
      loadingPromise = (async () => {
        const handlers = new Map<string, IpcHandleListener>()
        await load({
          handle: (channel, listener) => {
            handlers.set(channel, listener)
          }
        })
        loadedHandlers = handlers
        return handlers
      })().catch((error: unknown) => {
        loadingPromise = null
        throw error
      })
    }
    return loadingPromise
  }

  const callLoaded = (
    handlers: Map<string, IpcHandleListener>,
    channel: string,
    event: CoreIpcInvokeEvent,
    args: unknown[]
  ): unknown => {
    const fn = handlers.get(channel)
    if (!fn) {
      throw new Error(`No lazy IPC handler registered for ${channel}`)
    }
    return fn(event, ...args)
  }

  for (const channel of channels) {
    registrar.handle(channel, (event, ...args) =>
      loadedHandlers
        ? callLoaded(loadedHandlers, channel, event, args)
        : ensureLoaded().then((handlers) => callLoaded(handlers, channel, event, args))
    )
  }
}

const ALLOWED_CORE_IPC_CHANNELS = new Set<string>(BACKEND_CORE_IPC_INVOKE_CHANNELS)

export type BackendCoreIpcHost = {
  readonly registrar: IpcHandleRegistrar
  invoke(params: BackendRuntimeCoreIpcInvokeParams, signal: AbortSignal): Promise<unknown>
  cleanupSender(senderId: number): void
  syntheticSenderCount(): number
  dispose(): void
}

/**
 * Captures Row 7a IPC handlers behind an `IpcHandleRegistrar` in the desktop backend
 * and dispatches allow-listed channels with synthetic senders.
 */
export function createBackendCoreIpcHost(options?: {
  sendToRenderer?: (senderId: number, channel: string, args: unknown[]) => void
}): BackendCoreIpcHost {
  const handlers = new Map<string, IpcHandleListener>()
  const senders = createBackendSyntheticSenderRegistry({ send: options?.sendToRenderer })
  const activeCancellations = new Set<() => void>()
  let disposed = false

  const createSyntheticEvent = (sender: SyntheticSender): CoreIpcInvokeEvent =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Backend core IPC handlers only read event.sender.
    ({ sender }) as unknown as CoreIpcInvokeEvent

  return {
    registrar: {
      handle(channel: string, listener: IpcHandleListener): void {
        if (!disposed) {
          handlers.set(channel, listener)
        }
      }
    },

    async invoke(params, signal): Promise<unknown> {
      if (disposed) {
        throw new Error('Backend core IPC host is disposed.')
      }
      if (signal.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new Error('Core IPC call aborted')
      }
      const channel: BackendCoreIpcInvokeChannel = params.channel
      if (!ALLOWED_CORE_IPC_CHANNELS.has(channel)) {
        throw new Error(`Core IPC channel is not allow-listed: ${channel}`)
      }
      const handler = handlers.get(channel)
      if (!handler) {
        throw new Error(`Backend core IPC handler is not registered: ${channel}`)
      }

      const sender = senders.get(params.senderId)
      const event = createSyntheticEvent(sender)

      const firstArg = params.args[0]
      const listRequestToken =
        channel === 'aiVault:listSessions' &&
        typeof firstArg === 'object' &&
        firstArg !== null &&
        'requestToken' in firstArg &&
        typeof firstArg.requestToken === 'string'
          ? firstArg.requestToken
          : null

      const onAbort =
        listRequestToken !== null
          ? () => {
              const cancelHandler = handlers.get('aiVault:cancelListSessions')
              if (cancelHandler) {
                void Promise.resolve(
                  cancelHandler(
                    createSyntheticEvent(senders.getExistingOrEphemeral(params.senderId)),
                    {
                      requestToken: listRequestToken
                    }
                  )
                ).catch(() => {})
              }
            }
          : undefined
      if (onAbort) {
        activeCancellations.add(onAbort)
        signal.addEventListener('abort', onAbort, { once: true })
      }

      try {
        return await handler(event, ...params.args)
      } finally {
        if (onAbort) {
          signal.removeEventListener('abort', onAbort)
          activeCancellations.delete(onAbort)
        }
      }
    },

    cleanupSender: (senderId: number): void => senders.cleanup(senderId),
    syntheticSenderCount: (): number => senders.count(),
    dispose(): void {
      if (disposed) {
        return
      }
      disposed = true
      for (const cancel of activeCancellations) {
        cancel()
      }
      activeCancellations.clear()
      senders.dispose()
      handlers.clear()
    }
  }
}
