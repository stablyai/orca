import '../../daemon/pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDaemonSocketPath } from '../../daemon/launch/daemon-spawner'
import { DaemonServer } from '../../daemon/server/daemon-server'
import { DaemonClient } from '../../daemon/transport/client/daemon-client'
import { installProviderRelayRoute } from '../../provider-relay/provider-relay-route'
import { ToolRelayFronts } from './bot-tool-relay-fronts'

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  installProviderRelayRoute(null)
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

async function connectedDaemonClient(): Promise<DaemonClient> {
  const dir = mkdtempSync(join(tmpdir(), 'tool-relay-fronts-close-'))
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = join(dir, 'test.token')
  const server = new DaemonServer({
    socketPath,
    tokenPath,
    providerSpawn: true,
    spawnSubprocess: () => {
      throw new Error('no terminals here')
    }
  })
  await server.start()
  const client = new DaemonClient({ socketPath, tokenPath })
  await client.ensureConnected()
  cleanups.push(async () => {
    client.disconnect()
    await server.shutdown()
    rmSync(dir, { recursive: true, force: true })
  })
  return client
}

async function flushMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

describe('ToolRelayFronts retry timer lifecycle', () => {
  it('does not arm a retry timer when an in-flight serve rejects after close()', async () => {
    const client = await connectedDaemonClient()
    let rejectServe: ((reason: Error) => void) | undefined
    vi.spyOn(client, 'request').mockImplementation((type) => {
      expect(type).toBe('toolRelayFrontServe')
      return new Promise<never>((_resolve, reject) => {
        rejectServe = reject
      })
    })
    installProviderRelayRoute({
      current: async () => client,
      all: async () => [client],
      appVersion: 'test',
      idleStopMs: () => null
    })

    const fronts = new ToolRelayFronts(
      () => {},
      () => {},
      () => {}
    )
    const serving = fronts.serveAll()
    await vi.waitFor(() => expect(rejectServe).toBeDefined())

    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    fronts.close()
    rejectServe?.(new Error('daemon disconnected'))
    await serving
    await flushMicrotasks()

    expect(setTimeoutSpy).not.toHaveBeenCalled()
  })

  it('skips retry timer when an in-flight serve rejects after retireAllBut()', async () => {
    const client = await connectedDaemonClient()
    let rejectServe: ((reason: Error) => void) | undefined
    vi.spyOn(client, 'request').mockImplementation((type) => {
      expect(type).toBe('toolRelayFrontServe')
      return new Promise<never>((_resolve, reject) => {
        rejectServe = reject
      })
    })
    installProviderRelayRoute({
      current: async () => client,
      all: async () => [client],
      appVersion: 'test',
      idleStopMs: () => null
    })

    const fronts = new ToolRelayFronts(
      () => {},
      () => {},
      () => {}
    )
    cleanups.push(() => fronts.close())
    const serving = fronts.serveAll()
    await vi.waitFor(() => expect(rejectServe).toBeDefined())

    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    expect(fronts.retireAllBut(new Set())).toEqual([client])
    rejectServe?.(new Error('client retired'))
    await serving
    await flushMicrotasks()

    expect(setTimeoutSpy).not.toHaveBeenCalled()
  })
})
