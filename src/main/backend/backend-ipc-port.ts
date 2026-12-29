import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import process from 'node:process'
import type { createRuntimePipeTransport } from '#shared/runtime/runtime-ipc-pipes'
import { decodeStructuredValue, encodeStructuredValue } from '#shared/runtime/structured-json-codec'
import { errorMessage } from '#shared/errors/error-message'
import type { BackendNativePort } from './backend-message-port'

type BackendIpcEnvelope =
  | { __orcaBackendIpc: 'parent'; data: unknown; portIds: number[] }
  | { __orcaBackendIpc: 'child'; data: unknown }
  | { __orcaBackendIpc: 'port-msg'; portId: number; data: unknown }
  | { __orcaBackendIpc: 'port-close'; portId: number }

export type BackendParentChannel = {
  on(
    event: 'message',
    listener: (event: { data: unknown; ports: BackendNativePort[] }) => void
  ): unknown
  postMessage(message: unknown): void
}

function encodeEnvelope(envelope: BackendIpcEnvelope): BackendIpcEnvelope {
  return envelope.__orcaBackendIpc === 'port-close'
    ? envelope
    : { ...envelope, data: encodeStructuredValue(envelope.data) }
}

function isBackendIpcEnvelope(value: unknown): value is BackendIpcEnvelope {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Object.getOwnPropertyDescriptor(value, '__orcaBackendIpc')?.value === 'string'
  )
}

function createVirtualNativePort(
  portId: number,
  sendEnvelope: (envelope: BackendIpcEnvelope) => void,
  onClosed: () => void
): { port: BackendNativePort; deliver: (data: unknown) => void; closeRemote: () => void } {
  const emitter = new EventEmitter()
  let started = false
  let closed = false
  const queue: unknown[] = []

  const flush = (): void => {
    while (started && !closed && queue.length > 0) {
      emitter.emit('message', { data: queue.shift() })
    }
  }

  const closeLocal = (notifyRemote: boolean): void => {
    if (closed) {
      return
    }
    closed = true
    queue.length = 0
    onClosed()
    if (notifyRemote) {
      sendEnvelope({ __orcaBackendIpc: 'port-close', portId })
    }
    emitter.emit('close')
  }

  const port: BackendNativePort = {
    postMessage(message: unknown): void {
      if (!closed) {
        sendEnvelope({ __orcaBackendIpc: 'port-msg', portId, data: message })
      }
    },
    on(
      event: 'message' | 'close',
      listener: ((event: { data: unknown }) => void) | (() => void)
    ): unknown {
      return emitter.on(event, listener)
    },
    off(
      event: 'message' | 'close',
      listener: ((event: { data: unknown }) => void) | (() => void)
    ): unknown {
      return emitter.off(event, listener)
    },
    start(): void {
      if (!started) {
        started = true
        flush()
      }
    },
    close(): void {
      closeLocal(true)
    }
  }

  return {
    port,
    deliver(data: unknown): void {
      if (closed) {
        return
      }
      if (started) {
        emitter.emit('message', { data })
      } else {
        queue.push(data)
      }
    },
    closeRemote(): void {
      closeLocal(false)
    }
  }
}

type ChildTransport = ReturnType<typeof createRuntimePipeTransport>

function processTransport(): ChildTransport | undefined {
  if (typeof process.send !== 'function') {
    return undefined
  }
  return {
    get connected() {
      return process.connected
    },
    send: (message) => process.send?.(message),
    onMessage: (listener) => process.on('message', listener),
    onDisconnect: (listener) => process.on('disconnect', listener)
  }
}

export function createBackendChildIpcParent(
  transport = processTransport()
): BackendParentChannel | undefined {
  if (!transport) {
    return undefined
  }
  const emitter = new EventEmitter()
  const ports = new Map<number, ReturnType<typeof createVirtualNativePort>>()
  const sendEnvelope = (envelope: BackendIpcEnvelope): void => {
    if (transport.connected) {
      try {
        transport.send(encodeEnvelope(envelope))
      } catch (error) {
        if (transport.connected) {
          console.warn('[backend-ipc-port] failed to send child IPC envelope:', errorMessage(error))
        }
      }
    }
  }

  transport.onMessage((raw: unknown) => {
    if (!isBackendIpcEnvelope(raw)) {
      return
    }
    if (raw.__orcaBackendIpc === 'parent') {
      const created: BackendNativePort[] = raw.portIds.map((portId) => {
        const entry = createVirtualNativePort(portId, sendEnvelope, () => {
          ports.delete(portId)
        })
        ports.set(portId, entry)
        return entry.port
      })
      emitter.emit('message', { data: decodeStructuredValue(raw.data), ports: created })
      return
    }
    if (raw.__orcaBackendIpc === 'port-msg') {
      ports.get(raw.portId)?.deliver(decodeStructuredValue(raw.data))
      return
    }
    if (raw.__orcaBackendIpc === 'port-close') {
      ports.get(raw.portId)?.closeRemote()
    }
  })

  transport.onDisconnect(() => {
    for (const entry of ports.values()) {
      entry.closeRemote()
    }
  })

  return {
    on(event, listener) {
      return emitter.on(event, listener)
    },
    postMessage(message: unknown) {
      sendEnvelope({ __orcaBackendIpc: 'child', data: message })
    }
  }
}

type BackendIpcChild = Pick<
  ChildProcess,
  'pid' | 'exitCode' | 'signalCode' | 'stdout' | 'stderr' | 'connected'
> &
  Pick<EventEmitter, 'on' | 'once'> & {
    readonly launchThread?: 'worker' | 'main'
    readonly creationMs?: number
    send(message: object): void
    kill(): boolean
  }

/** Parent-side `UtilityProcess`-compatible bridge over a spawned `orca-runtime` IPC child. */
export function createBackendParentIpcBridge(
  child: BackendIpcChild,
  creationMs?: number
): {
  readonly pid: number | undefined
  readonly launchThread: 'worker' | 'main'
  readonly creationMs: number | undefined
  readonly rawExitCode: number | null
  readonly rawExitSignal: NodeJS.Signals | null
  readonly stdout: ChildProcess['stdout']
  readonly stderr: ChildProcess['stderr']
  postMessage(message: unknown, transfer?: BackendNativePort[]): void
  kill(): boolean
  on(event: string, listener: (...args: unknown[]) => void): unknown
  once(event: string, listener: (...args: unknown[]) => void): unknown
  off(event: string, listener: (...args: unknown[]) => void): unknown
} {
  const emitter = new EventEmitter()
  const bridgedPorts = new Map<number, BackendNativePort>()
  let nextPortId = 1
  let exited = false

  const sendEnvelope = (envelope: BackendIpcEnvelope): void => {
    if (child.connected) {
      try {
        child.send(encodeEnvelope(envelope))
      } catch (error) {
        if (child.connected) {
          console.warn('[backend-ipc-port] failed to send IPC envelope:', errorMessage(error))
        }
      }
    }
  }

  const closeAllPorts = (): void => {
    for (const port of bridgedPorts.values()) {
      try {
        port.close()
      } catch {
        // Best-effort cleanup.
      }
    }
    bridgedPorts.clear()
  }

  child.on('message', (raw: unknown) => {
    if (!isBackendIpcEnvelope(raw)) {
      return
    }
    if (raw.__orcaBackendIpc === 'child') {
      emitter.emit('message', decodeStructuredValue(raw.data))
      return
    }
    if (raw.__orcaBackendIpc === 'port-msg') {
      bridgedPorts.get(raw.portId)?.postMessage(decodeStructuredValue(raw.data))
      return
    }
    if (raw.__orcaBackendIpc === 'port-close') {
      const port = bridgedPorts.get(raw.portId)
      if (port) {
        bridgedPorts.delete(raw.portId)
        port.close()
      }
    }
  })
  child.once('spawn', () => emitter.emit('spawn'))
  child.on('error', (error: Error) => emitter.emit('error', error))
  child.once('exit', (code: number | null) => {
    exited = true
    closeAllPorts()
    emitter.emit('exit', code ?? 1)
  })

  return {
    get pid() {
      return child.pid
    },
    get launchThread() {
      return child.launchThread ?? 'main'
    },
    get creationMs() {
      return child.creationMs ?? creationMs
    },
    get rawExitCode() {
      return child.exitCode
    },
    get rawExitSignal() {
      return child.signalCode
    },
    get stdout() {
      return child.stdout
    },
    get stderr() {
      return child.stderr
    },
    postMessage(message: unknown, transfer: BackendNativePort[] = []): void {
      if (exited || !child.connected) {
        for (const port of transfer) {
          try {
            port.close()
          } catch {
            // Best-effort cleanup for ports handed to an already-exited child.
          }
        }
        return
      }
      const portIds: number[] = []
      for (const port of transfer) {
        const portId = nextPortId++
        portIds.push(portId)
        bridgedPorts.set(portId, port)
        port.on('message', (event: { data: unknown }) => {
          sendEnvelope({ __orcaBackendIpc: 'port-msg', portId, data: event.data })
        })
        port.on('close', () => {
          if (bridgedPorts.delete(portId)) {
            sendEnvelope({ __orcaBackendIpc: 'port-close', portId })
          }
        })
      }
      // Send the parent envelope before starting transferred ports so the child creates them first.
      sendEnvelope({ __orcaBackendIpc: 'parent', data: message, portIds })
      for (const port of transfer) {
        port.start()
      }
    },
    kill(): boolean {
      return child.kill()
    },
    on(event: string, listener: (...args: unknown[]) => void): unknown {
      return emitter.on(event, listener)
    },
    once(event: string, listener: (...args: unknown[]) => void): unknown {
      return emitter.once(event, listener)
    },
    off(event: string, listener: (...args: unknown[]) => void): unknown {
      return emitter.off(event, listener)
    }
  }
}
