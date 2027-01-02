import type { BackendRpcDispatch } from '#shared/backend/backend-port-rpc-limits'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { EventEmitter } from 'node:events'
import { lookupWindowRelayChannel } from '#shared/backend/backend-window-relay-channels'
import { BACKEND_NATIVE_CHAT_HOST_SEND_CHANNELS } from '#shared/backend/backend-native-chat-ipc-channels'
import { BACKEND_NOTEBOOK_HOST_SEND_CHANNELS } from '#shared/backend/backend-notebook-ipc-channels'
import {
  BACKEND_CONTROL_IPC_INVOKE_CHANNELS,
  BACKEND_CORE_IPC_NOTIFY_CHANNELS,
  type BackendRuntimeCoreIpcInvokeParams,
  type BackendRuntimeCoreIpcNotifyParams
} from '#shared/backend/backend-runtime-contract'
import type { IpcHandleListener } from '../ipc/lazy-ipc-group'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import type { AgentStatusNotifyListener } from '../ipc/agent-hooks/agent-pane-authority-ipc'
import type { RendererReplySource } from '../window/renderer-relays/renderer-reply-source'

export { registerLazyIpcGroup as registerLazyBackendIpcGroup } from '../ipc/lazy-ipc-group'

type CoreIpcInvokeEvent = Parameters<IpcHandleListener>[0]
type SyntheticSender = CoreIpcInvokeEvent['sender']
type QueuedSend = { channel: string; args: unknown[] }
type SyntheticSenderEntry = {
  emitter: EventEmitter
  sender: SyntheticSender
  destroyed: boolean
  serialQueue: QueuedSend[]
  serialHead: number
  serialDraining: boolean
}
type SenderSendHandler = (
  senderId: number,
  channel: string,
  args: unknown[],
  dispatch?: BackendRpcDispatch
) => unknown

const SERIAL_HOST_SEND_CHANNELS = new Set<string>([
  'plugins:panelPush',
  ...BACKEND_NOTEBOOK_HOST_SEND_CHANNELS,
  ...BACKEND_NATIVE_CHAT_HOST_SEND_CHANNELS
])
const SENDER_CREATING_NOTIFY_CHANNELS = new Set<string>(['nativeChat:subscribe'])

export type BackendSyntheticSenderRegistry = {
  get(
    senderId: number,
    lifecycle?: Pick<SyntheticSender, 'isCrashed' | 'isLoadingMainFrame'>
  ): SyntheticSender
  getExistingOrEphemeral(
    senderId: number,
    lifecycle?: Pick<SyntheticSender, 'isCrashed' | 'isLoadingMainFrame'>
  ): SyntheticSender
  emit(senderId: number, event: string, ...args: unknown[]): void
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
  push?: (senderId: number, channel: string, args: unknown[]) => boolean
  send?: SenderSendHandler
}): BackendSyntheticSenderRegistry {
  const entries = new Map<number, SyntheticSenderEntry>()
  const sendToRenderer = options?.send
  const drainSerialQueue = async (senderId: number, entry: SyntheticSenderEntry): Promise<void> => {
    try {
      while (!entry.destroyed && entry.serialHead < entry.serialQueue.length) {
        const next = entry.serialQueue[entry.serialHead++]!
        if (entry.serialHead === entry.serialQueue.length) {
          entry.serialQueue.length = 0
          entry.serialHead = 0
        } else if (entry.serialHead >= 1024 && entry.serialHead * 2 >= entry.serialQueue.length) {
          entry.serialQueue.splice(0, entry.serialHead)
          entry.serialHead = 0
        }
        try {
          await sendToRenderer?.(senderId, next.channel, next.args)
        } catch {}
      }
    } finally {
      entry.serialDraining = false
      if (!entry.destroyed && entry.serialHead < entry.serialQueue.length) {
        entry.serialDraining = true
        void drainSerialQueue(senderId, entry)
      }
    }
  }
  const createEphemeral = (
    senderId: number,
    lifecycle?: Pick<SyntheticSender, 'isCrashed' | 'isLoadingMainFrame'>
  ): SyntheticSender =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Notify handlers only read sender.id or ignore event; ephemeral proxy never allocates cached listeners.
    ({
      ...lifecycle,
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
    entry.serialQueue.length = 0
    entry.serialHead = 0
    entry.emitter.emit('destroyed')
    entry.emitter.removeAllListeners()
  }

  return {
    get(
      senderId: number,
      lifecycle?: Pick<SyntheticSender, 'isCrashed' | 'isLoadingMainFrame'>
    ): SyntheticSender {
      const existing = entries.get(senderId)
      if (existing && !existing.destroyed) {
        return existing.sender
      }
      const emitter = new EventEmitter().setMaxListeners(0)
      const entry: SyntheticSenderEntry = {
        emitter,
        destroyed: false,
        serialQueue: [],
        serialHead: 0,
        serialDraining: false,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Backend IPC handlers only read sender.id, isDestroyed(), send(), and EventEmitter hooks.
        sender: {
          ...lifecycle,
          id: senderId,
          isDestroyed: () => entry.destroyed,
          send: (channel: string, ...args: unknown[]) => {
            if (entry.destroyed || options?.push?.(senderId, channel, args) || !sendToRenderer) {
              return
            }
            if (!SERIAL_HOST_SEND_CHANNELS.has(channel)) {
              void sendToRenderer(senderId, channel, args)
              return
            }
            entry.serialQueue.push({ channel, args })
            if (!entry.serialDraining) {
              entry.serialDraining = true
              void drainSerialQueue(senderId, entry)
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
    getExistingOrEphemeral(
      senderId: number,
      lifecycle?: Pick<SyntheticSender, 'isCrashed' | 'isLoadingMainFrame'>
    ): SyntheticSender {
      const existing = entries.get(senderId)
      return existing && !existing.destroyed
        ? existing.sender
        : createEphemeral(senderId, lifecycle)
    },
    emit: (id, event, ...args) => {
      entries.get(id)?.emitter.emit(event, ...args)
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

const ALLOWED_CORE_IPC_CHANNELS = new Set<string>(BACKEND_CONTROL_IPC_INVOKE_CHANNELS)
const ALLOWED_CORE_IPC_NOTIFY_CHANNELS = new Set<string>(BACKEND_CORE_IPC_NOTIFY_CHANNELS)

export type BackendCoreIpcHost = {
  readonly registrar: AgentHookIpcRegistrar & RendererReplySource
  windowSenders: BackendSyntheticSenderRegistry
  reportMissingHandlers(): void
  invoke(
    params: BackendRuntimeCoreIpcInvokeParams,
    signal: AbortSignal,
    owner?: SyntheticSender,
    ports?: Electron.MessagePortMain[]
  ): Promise<unknown>
  notify(params: BackendRuntimeCoreIpcNotifyParams): void
  cleanupSender(senderId: number): void
  hasLiveSender(senderId: number): boolean
  syntheticSenderCount(): number
  dispose(): void
}

async function invokeProvision(
  event: CoreIpcInvokeEvent,
  handler: IpcHandleListener,
  args: unknown[],
  signal: AbortSignal,
  send: SenderSendHandler
): Promise<unknown> {
  const sender = event.sender
  const dispatch: BackendRpcDispatch = {}
  const outputSender = Object.assign({}, sender, {
    send(channel: string, ...payload: unknown[]) {
      if (!sender.isDestroyed()) {
        void send(sender.id, channel, payload, dispatch)
      }
    }
  })
  try {
    return await handler({ ...event, sender: outputSender }, ...args)
  } finally {
    // The reply bypasses the FIFO. Wait only for this create's last queued chunk to leave it.
    if (dispatch.waiting && !sender.isDestroyed()) {
      const gone = new AbortController()
      const stop = () => gone.abort()
      sender.once('destroyed', stop)
      try {
        await waitForPromiseWithSignal(
          dispatch.waiting.promise,
          AbortSignal.any([signal, gone.signal])
        ).catch(() => {})
      } finally {
        sender.removeListener('destroyed', stop)
      }
    }
  }
}

/** Captures Row 7a IPC handlers behind an `IpcHandleRegistrar` in the desktop backend. */
export function createBackendCoreIpcHost(options?: {
  push?: (senderId: number, channel: string, args: unknown[]) => boolean
  sendToRenderer?: SenderSendHandler
}): BackendCoreIpcHost {
  const handlers = new Map<string, IpcHandleListener>()
  const onListeners = new Map<string, AgentStatusNotifyListener[]>()
  const senders = createBackendSyntheticSenderRegistry({
    send: options?.sendToRenderer,
    push: options?.push
  })
  const windowSenders = createBackendSyntheticSenderRegistry({ send: options?.sendToRenderer })
  const activeCancellations = new Set<() => void>()
  let disposed = false
  const createEvent = (
    sender: SyntheticSender,
    ports?: Electron.MessagePortMain[]
  ): CoreIpcInvokeEvent =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Backend core IPC handlers read the synthetic sender and optional transferred ports.
    ({ sender, ports }) as unknown as CoreIpcInvokeEvent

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
    windowSenders,
    reportMissingHandlers() {
      if (process.env.ORCA_E2E_CHECK_BACKEND_IPC !== '1' || !process.versions.electron) {
        return
      }
      for (const [allowed, registered] of [
        [ALLOWED_CORE_IPC_CHANNELS, handlers],
        [ALLOWED_CORE_IPC_NOTIFY_CHANNELS, onListeners]
      ] as const) {
        for (const channel of allowed) {
          // Window replies register listeners only while a renderer request is pending.
          if (!registered.has(channel) && lookupWindowRelayChannel(channel)?.kind !== 'notify') {
            console.error(`Backend core IPC handler is not registered: ${channel}`)
          }
        }
      }
    },
    async invoke(params, signal, owner, ports): Promise<unknown> {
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
      const sender =
        owner ??
        (params.senderId === 0 ? senders.getExistingOrEphemeral(0) : senders.get(params.senderId))
      const onAbort = cancelCall
        ? () => {
            const cancel = handlers.get(cancelCall[0])
            if (cancel) {
              const ev = createEvent(sender)
              void Promise.resolve(cancel(ev, cancelCall[1])).catch(() => {})
            }
          }
        : undefined
      if (onAbort) {
        activeCancellations.add(onAbort)
        signal.addEventListener('abort', onAbort, { once: true })
      }
      try {
        if (params.senderWindow) {
          senderWindows.set(sender, params.senderWindow)
        }
        if (params.channel === 'ephemeralVm:provision' && options?.sendToRenderer) {
          return await invokeProvision(
            createEvent(sender),
            handler,
            params.args,
            signal,
            options.sendToRenderer
          )
        }
        return await handler(createEvent(sender, ports), ...params.args)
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
      const sender =
        params.channel === 'ui:wslMoveTypingLockResponse' ||
        params.channel === 'ui:projectMovePauseResponse'
          ? windowSenders.getExistingOrEphemeral(params.senderId)
          : params.senderId !== 0 && SENDER_CREATING_NOTIFY_CHANNELS.has(params.channel)
            ? senders.get(params.senderId)
            : senders.getExistingOrEphemeral(params.senderId)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: notify listeners only read event.sender, which the synthetic event provides.
      const event = createEvent(sender) as unknown as Parameters<AgentStatusNotifyListener>[0]
      listeners.slice().forEach((listener) => listener(event, ...params.args))
    },
    cleanupSender(senderId): void {
      senders.cleanup(senderId)
      windowSenders.cleanup(senderId)
    },
    hasLiveSender: (senderId: number): boolean => senders.has(senderId),
    syntheticSenderCount: (): number => senders.count(),
    dispose(): void {
      if (disposed) {
        return
      }
      disposed = true
      activeCancellations.forEach((cancel) => cancel())
      activeCancellations.clear()
      windowSenders.dispose()
      senders.dispose()
      handlers.clear()
      onListeners.clear()
    }
  }
}
