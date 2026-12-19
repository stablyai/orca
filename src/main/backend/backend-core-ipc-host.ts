import { EventEmitter } from 'node:events'
import {
  BACKEND_CONTROL_IPC_INVOKE_CHANNELS,
  BACKEND_CORE_IPC_NOTIFY_CHANNELS,
  type BackendRuntimeCoreIpcInvokeParams,
  type BackendRuntimeCoreIpcNotifyParams
} from '../../shared/backend/backend-runtime-contract'
import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import type { AgentStatusNotifyListener } from '../ipc/agent-hooks/agent-pane-authority-ipc'

type CoreIpcInvokeEvent = Parameters<IpcHandleListener>[0]
type SyntheticSender = CoreIpcInvokeEvent['sender']
type SyntheticSenderEntry = { emitter: EventEmitter; sender: SyntheticSender; destroyed: boolean }

export type BackendSyntheticSenderRegistry = {
  get(senderId: number): SyntheticSender
  getExistingOrEphemeral(senderId: number): SyntheticSender
  cleanup(senderId: number): void
  has(senderId: number): boolean
  count(): number
  dispose(): void
}

const senderWindows = new WeakMap<
  SyntheticSender,
  BackendRuntimeCoreIpcInvokeParams['senderWindow']
>()
export function resolveBackendSenderWindow(sender: SyntheticSender) {
  return sender.isDestroyed() ? null : (senderWindows.get(sender) ?? null)
}

const noop = (): undefined => undefined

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
      send: noop,
      on: noop,
      once: noop,
      off: noop,
      removeListener: noop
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
          on: (ev: string, fn: (...a: unknown[]) => void) => emitter.on(ev, fn),
          once: (ev: string, fn: (...a: unknown[]) => void) => emitter.once(ev, fn),
          off: (ev: string, fn: (...a: unknown[]) => void) => emitter.off(ev, fn),
          removeListener: (ev: string, fn: (...a: unknown[]) => void) =>
            emitter.removeListener(ev, fn)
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
    has(senderId: number): boolean {
      const existing = entries.get(senderId)
      return existing !== undefined && !existing.destroyed
    },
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
  let loaded: Map<string, IpcHandleListener> | null = null
  let pending: Promise<Map<string, IpcHandleListener>> | null = null
  const ensureLoaded = (): Promise<Map<string, IpcHandleListener>> => {
    if (loaded) {
      return Promise.resolve(loaded)
    }
    pending ??= (async () => {
      const handlers = new Map<string, IpcHandleListener>()
      await load({ handle: (ch, fn) => handlers.set(ch, fn) })
      loaded = handlers
      return handlers
    })().catch((error: unknown) => {
      pending = null
      throw error
    })
    return pending
  }
  const run = (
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
      loaded
        ? run(loaded, channel, event, args)
        : ensureLoaded().then((handlers) => run(handlers, channel, event, args))
    )
  }
}

const ALLOWED_CORE_IPC_CHANNELS = new Set<string>(BACKEND_CONTROL_IPC_INVOKE_CHANNELS)
const ALLOWED_CORE_IPC_NOTIFY_CHANNELS = new Set<string>(BACKEND_CORE_IPC_NOTIFY_CHANNELS)

export type BackendCoreIpcHost = {
  readonly registrar: AgentHookIpcRegistrar
  invoke(params: BackendRuntimeCoreIpcInvokeParams, signal: AbortSignal): Promise<unknown>
  notify(params: BackendRuntimeCoreIpcNotifyParams): void
  cleanupSender(senderId: number): void
  hasLiveSender(senderId: number): boolean
  syntheticSenderCount(): number
  dispose(): void
}

/** Captures Row 7a IPC handlers behind an `IpcHandleRegistrar` in the desktop backend. */
export function createBackendCoreIpcHost(options?: {
  sendToRenderer?: (senderId: number, channel: string, args: unknown[]) => void
}): BackendCoreIpcHost {
  const handlers = new Map<string, IpcHandleListener>()
  const onListeners = new Map<string, AgentStatusNotifyListener[]>()
  const senders = createBackendSyntheticSenderRegistry({ send: options?.sendToRenderer })
  const activeCancellations = new Set<() => void>()
  let disposed = false
  const createEvent = (sender: SyntheticSender, invokeSignal?: AbortSignal): CoreIpcInvokeEvent =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Synthetic events provide the sender and optional transport cancellation signal.
    ({ sender, invokeSignal }) as unknown as CoreIpcInvokeEvent

  return {
    registrar: {
      handle: (channel, listener) => {
        if (!disposed) {
          handlers.set(channel, listener)
        }
      },
      removeHandler: (channel) => {
        handlers.delete(channel)
      },
      on: (channel, listener) => {
        if (!disposed) {
          onListeners.set(channel, [...(onListeners.get(channel) ?? []), listener])
        }
      },
      removeListener: (channel, listener) => {
        const current = onListeners.get(channel)
        if (!current) {
          return
        }
        const next = current.filter((fn) => fn !== listener)
        if (next.length === 0) {
          onListeners.delete(channel)
        } else {
          onListeners.set(channel, next)
        }
      },
      removeAllListeners: (channel) => {
        onListeners.delete(channel)
      }
    },
    async invoke(params, signal): Promise<unknown> {
      if (disposed) {
        throw new Error('Backend core IPC host is disposed.')
      }
      if (signal.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new Error('Core IPC call aborted')
      }
      if (!ALLOWED_CORE_IPC_CHANNELS.has(params.channel)) {
        throw new Error(`Core IPC channel is not allow-listed: ${params.channel}`)
      }
      const handler = handlers.get(params.channel)
      if (!handler) {
        throw new Error(`Backend core IPC handler is not registered: ${params.channel}`)
      }
      const first = params.args[0]
      const cancelCall =
        params.channel === 'aiVault:listSessions' &&
        typeof first === 'object' &&
        first !== null &&
        'requestToken' in first &&
        typeof first.requestToken === 'string'
          ? (['aiVault:cancelListSessions', { requestToken: first.requestToken }] as const)
          : params.channel === 'workspaceCleanup:scan' &&
              typeof first === 'object' &&
              first !== null &&
              'scanId' in first &&
              typeof first.scanId === 'string'
            ? (['workspaceCleanup:cancelScan', first.scanId] as const)
            : null
      const onAbort = cancelCall
        ? () => {
            const cancel = handlers.get(cancelCall[0])
            if (cancel) {
              const ev = createEvent(senders.getExistingOrEphemeral(params.senderId))
              void Promise.resolve(cancel(ev, cancelCall[1])).catch(() => {})
            }
          }
        : undefined
      if (onAbort) {
        activeCancellations.add(onAbort)
        signal.addEventListener('abort', onAbort, { once: true })
      }
      try {
        const sender =
          params.senderId === 0 ? senders.getExistingOrEphemeral(0) : senders.get(params.senderId)
        if (params.senderWindow) {
          senderWindows.set(sender, params.senderWindow)
        }
        return await handler(createEvent(sender, signal), ...params.args)
      } finally {
        if (onAbort) {
          signal.removeEventListener('abort', onAbort)
          activeCancellations.delete(onAbort)
        }
      }
    },
    notify(params): void {
      const listeners =
        disposed || !ALLOWED_CORE_IPC_NOTIFY_CHANNELS.has(params.channel)
          ? undefined
          : onListeners.get(params.channel)
      if (!listeners?.length) {
        return
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: notify listeners only read event.sender, which the synthetic event provides.
      const event = createEvent(
        senders.getExistingOrEphemeral(params.senderId)
      ) as unknown as Parameters<AgentStatusNotifyListener>[0]
      listeners.slice().forEach((listener) => listener(event, ...params.args))
    },
    cleanupSender: (senderId: number): void => senders.cleanup(senderId),
    hasLiveSender: (senderId: number): boolean => senders.has(senderId),
    syntheticSenderCount: (): number => senders.count(),
    dispose(): void {
      if (disposed) {
        return
      }
      disposed = true
      activeCancellations.forEach((cancel) => cancel())
      activeCancellations.clear()
      senders.dispose()
      handlers.clear()
      onListeners.clear()
    }
  }
}
