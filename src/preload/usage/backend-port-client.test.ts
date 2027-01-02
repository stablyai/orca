import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BACKEND_CONNECTION_CHANGED,
  type BackendConnectionStatus
} from '#shared/backend/backend-service-constants'
import { BACKEND_DOCUMENT_IPC_ARGUMENT } from '#shared/backend/desktop-core-owner-switch'
import { BackendPortRpcCore } from '#shared/backend/backend-port-rpc-core'
import { demuxBackendPort } from '#shared/backend/backend-terminal-port-contract'
import { adaptRendererPort } from '../backend/acquire-backend-port'

type PortResult = { port: MessagePort; incarnation: string }
type Deferred = {
  promise: Promise<PortResult>
  resolve: (value: PortResult) => void
  reject: (error: Error) => void
}

function deferred(): Deferred {
  let resolve!: (value: PortResult) => void
  let reject!: (error: Error) => void
  const promise = new Promise<PortResult>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createConnectedPort(incarnation: string) {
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

async function loadClient() {
  vi.resetModules()
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const attempts: Deferred[] = []

  vi.doMock('electron', () => ({
    ipcRenderer: {
      send: vi.fn(),
      on: (channel: string, listener: (...args: unknown[]) => void) => {
        const set = listeners.get(channel) ?? new Set()
        set.add(listener)
        listeners.set(channel, set)
      }
    }
  }))
  vi.doMock('#shared/backend/desktop-core-owner-switch', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    ORCA_DESKTOP_CORE_OWNER_IS_BACKEND: true
  }))
  vi.doMock('../backend/acquire-backend-port', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    acquireBackendPort: vi.fn(() => {
      const next = deferred()
      attempts.push(next)
      return next.promise
    })
  }))

  const originalArgv = process.argv
  process.argv = [
    ...originalArgv.filter((a) => a !== BACKEND_DOCUMENT_IPC_ARGUMENT),
    BACKEND_DOCUMENT_IPC_ARGUMENT
  ]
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
  it('retries a doomed waiting attempt after connected and avoids double-open on plain restart', async () => {
    const cleanups: (() => void)[] = []
    try {
      const { client, attempts, emitConnection } = await loadClient()
      const firstCall = client.callDocument('runtime:call', { id: 1 })
      expect(attempts).toHaveLength(1)

      emitConnection({ connected: true, unavailable: false })
      attempts[0]!.reject(new Error('Orca backend disconnected.'))
      await vi.waitFor(() => expect(attempts).toHaveLength(2))

      const portA = createConnectedPort('inc-2')
      cleanups.push(portA.close)
      attempts[1]!.resolve({ port: portA.port, incarnation: portA.incarnation })
      await expect(firstCall).resolves.toEqual({
        ok: true,
        method: 'runtime:call',
        incarnation: 'inc-2'
      })

      emitConnection({ connected: false, unavailable: false })
      const plainRestartCall = client.callDocument('runtime:call', { id: 2 })
      expect(attempts).toHaveLength(3)
      emitConnection({ connected: true, unavailable: false })
      const portB = createConnectedPort('inc-3')
      cleanups.push(portB.close)
      attempts[2]!.resolve({ port: portB.port, incarnation: portB.incarnation })
      await expect(plainRestartCall).resolves.toEqual({
        ok: true,
        method: 'runtime:call',
        incarnation: 'inc-3'
      })
      expect(attempts).toHaveLength(3)
    } finally {
      cleanups.forEach((fn) => fn())
    }
  })
})
