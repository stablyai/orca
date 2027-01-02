import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BACKEND_CONNECTION_CHANGED,
  type BackendConnectionStatus
} from '#shared/backend/backend-service-constants'
import { BACKEND_DOCUMENT_IPC_ARGUMENT } from '#shared/backend/desktop-core-owner-switch'
import { BackendPortRpcCore } from '#shared/backend/backend-port-rpc-core'
import { demuxBackendPort } from '#shared/backend/backend-terminal-port-contract'
import { adaptRendererPort } from '../backend/acquire-backend-port'

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: Error) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createConnectedPort(incarnation: string): {
  port: MessagePort
  incarnation: string
  close: () => void
} {
  const { port1, port2 } = new MessageChannel()
  const server = new BackendPortRpcCore(
    demuxBackendPort(
      adaptRendererPort(port1),
      'toBackend',
      () => false,
      () => {}
    ),
    incarnation,
    async (method) => ({ ok: true, method, incarnation })
  )
  return {
    port: port2,
    incarnation,
    close: () => {
      server.close()
      port2.close()
    }
  }
}

async function loadClient(documentIpc: boolean) {
  vi.resetModules()
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const attempts: Deferred<{ port: MessagePort; incarnation: string }>[] = []

  vi.doMock('electron', () => ({
    ipcRenderer: {
      invoke: vi.fn(),
      send: vi.fn(),
      on: (channel: string, listener: (...args: unknown[]) => void) => {
        const set = listeners.get(channel) ?? new Set()
        set.add(listener)
        listeners.set(channel, set)
      },
      removeListener: (channel: string, listener: (...args: unknown[]) => void) => {
        listeners.get(channel)?.delete(listener)
      }
    }
  }))
  vi.doMock('#shared/backend/desktop-core-owner-switch', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    ORCA_DESKTOP_CORE_OWNER_IS_BACKEND: documentIpc
  }))
  vi.doMock('../backend/acquire-backend-port', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    acquireBackendPort: vi.fn(() => {
      const next = deferred<{ port: MessagePort; incarnation: string }>()
      attempts.push(next)
      return next.promise
    })
  }))

  const originalArgv = process.argv
  process.argv = documentIpc
    ? [
        ...originalArgv.filter((a) => a !== BACKEND_DOCUMENT_IPC_ARGUMENT),
        BACKEND_DOCUMENT_IPC_ARGUMENT
      ]
    : originalArgv.filter((a) => a !== BACKEND_DOCUMENT_IPC_ARGUMENT)
  try {
    const client = await import('./backend-port-client')
    const emitConnection = (state: BackendConnectionStatus): void => {
      listeners.get(BACKEND_CONNECTION_CHANGED)?.forEach((fn) => fn({}, state))
    }
    return { client, attempts, emitConnection }
  } finally {
    process.argv = originalArgv
  }
}

afterEach(() => {
  vi.doUnmock('electron')
  vi.doUnmock('#shared/backend/desktop-core-owner-switch')
  vi.doUnmock('../backend/acquire-backend-port')
  vi.resetModules()
})

describe('backend-port-client reconnect retry', () => {
  it('retries a doomed waiting attempt once after connected, avoids double-open on plain restart, and stays inert in normal mode', async () => {
    const cleanups: (() => void)[] = []
    try {
      // Backend mode: connected arrives while a doomed attempt is waiting -> retries once and succeeds.
      const backend = await loadClient(true)
      const firstCall = backend.client.callDocument('runtime:call', { id: 1 })
      expect(backend.attempts).toHaveLength(1)

      backend.emitConnection({ connected: true, unavailable: false })
      backend.attempts[0]!.reject(new Error('Orca backend disconnected.'))
      await vi.waitFor(() => expect(backend.attempts).toHaveLength(2))

      const portA = createConnectedPort('inc-2')
      cleanups.push(portA.close)
      backend.attempts[1]!.resolve({ port: portA.port, incarnation: portA.incarnation })
      await expect(firstCall).resolves.toEqual({
        ok: true,
        method: 'runtime:call',
        incarnation: 'inc-2'
      })

      // Plain single restart: waiting attempt succeeds after connected -> only one acquisition, no double-open.
      backend.emitConnection({ connected: false, unavailable: false })
      const plainRestartCall = backend.client.callDocument('runtime:call', { id: 2 })
      expect(backend.attempts).toHaveLength(3)
      backend.emitConnection({ connected: true, unavailable: false })
      const portB = createConnectedPort('inc-3')
      cleanups.push(portB.close)
      backend.attempts[2]!.resolve({ port: portB.port, incarnation: portB.incarnation })
      await expect(plainRestartCall).resolves.toEqual({
        ok: true,
        method: 'runtime:call',
        incarnation: 'inc-3'
      })
      expect(backend.attempts).toHaveLength(3)

      // Bounded to once: if the retry also fails, it rejects instead of looping even after another connected event.
      backend.emitConnection({ connected: false, unavailable: false })
      const doomedTwice = backend.client.callDocument('runtime:call', { id: 3 })
      expect(backend.attempts).toHaveLength(4)
      backend.emitConnection({ connected: true, unavailable: false })
      backend.attempts[3]!.reject(new Error('first failure'))
      await vi.waitFor(() => expect(backend.attempts).toHaveLength(5))
      backend.emitConnection({ connected: true, unavailable: false })
      backend.attempts[4]!.reject(new Error('second failure'))
      await expect(doomedTwice).rejects.toThrow('second failure')
      expect(backend.attempts).toHaveLength(5)

      // Normal mode (documentIpcEnabled = false): connected never triggers a retry.
      const normal = await loadClient(false)
      expect(normal.client.documentIpcEnabled).toBe(false)
      const normalCall = normal.client.callDocument('usage:read', {})
      expect(normal.attempts).toHaveLength(1)
      normal.emitConnection({ connected: true, unavailable: false })
      normal.attempts[0]!.reject(new Error('normal failure'))
      await expect(normalCall).rejects.toThrow('normal failure')
      expect(normal.attempts).toHaveLength(1)
    } finally {
      cleanups.forEach((fn) => fn())
    }
  })
})
