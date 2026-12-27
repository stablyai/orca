import type { IpcMainInvokeEvent } from 'electron'

export type IpcHandleListener = (event: IpcMainInvokeEvent, ...args: any[]) => unknown

export type IpcHandleRegistrar<Channel extends string = string> = {
  handle(channel: Channel, listener: IpcHandleListener): void
}

/** Installs one handler per channel the registrar accepts; a missing or unlisted channel is a type error. */
export function registerIpcHandlers<Channel extends string>(
  ipc: IpcHandleRegistrar<Channel>,
  handlers: Record<NoInfer<Channel>, IpcHandleListener>
): void {
  const registrar: IpcHandleRegistrar = ipc
  for (const [channel, listener] of Object.entries<IpcHandleListener>(handlers)) {
    registrar.handle(channel, listener)
  }
}

/** Registers channels immediately and loads their handlers on first invoke. Electron-free, so the backend can use it. */
export function registerLazyIpcGroup<const Channel extends string>(
  registrar: IpcHandleRegistrar,
  channels: readonly Channel[],
  load: (ipc: IpcHandleRegistrar<Channel>) => Promise<void>
): void {
  let loaded: Map<string, IpcHandleListener> | null = null
  let pending: Promise<Map<string, IpcHandleListener>> | null = null

  const ensureLoaded = (): Promise<Map<string, IpcHandleListener>> => {
    pending ??= (async () => {
      const handlers = new Map<string, IpcHandleListener>()
      await load({ handle: (channel, listener) => handlers.set(channel, listener) })
      const missing = channels.filter((channel) => !handlers.has(channel))
      if (missing.length > 0) {
        console.error(`[ipc] Lazy group loaded without handlers for: ${missing.join(', ')}`)
      }
      loaded = handlers
      return handlers
    })().catch((error: unknown) => {
      pending = null
      throw error
    })
    return pending
  }

  for (const channel of channels) {
    const run = (
      handlers: Map<string, IpcHandleListener>,
      ...params: Parameters<IpcHandleListener>
    ): unknown => {
      const listener = handlers.get(channel)
      if (!listener) {
        throw new Error(`No lazy IPC handler registered for ${channel}`)
      }
      return listener(...params)
    }
    registrar.handle(channel, (...params) =>
      loaded ? run(loaded, ...params) : ensureLoaded().then((handlers) => run(handlers, ...params))
    )
  }
}
