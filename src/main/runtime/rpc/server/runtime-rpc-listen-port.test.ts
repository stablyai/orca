import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DesktopRelayService } from '../../mobile-cloud-relay/desktop-relay-service'
import { createDesktopRelayServiceInstaller } from '../../mobile-cloud-relay/desktop-relay-service-installer'
import { getOrcaCloudAuthConfig } from '../../../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { OrcaRuntimeService } from '../../orca-runtime'
import { STATUS_METHODS } from '../methods/host-management/status'
import { readRuntimeMetadata } from './runtime-metadata'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { createRuntimeTransportMetadata } from './runtime-rpc-socket-metadata'
import { sendRequest } from './runtime-rpc-test-harness'

let userDataPath: string
const cleanups: (() => Promise<void>)[] = []

async function occupy(port: number, host = '127.0.0.1'): Promise<{ port: number; server: Server }> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, resolve)
  })
  cleanups.push(() => new Promise((resolve) => server.close(() => resolve())))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('expected a TCP address')
  }
  return { port: address.port, server }
}

async function freePort(): Promise<number> {
  const { port, server } = await occupy(0)
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

function saveFallbackPort(port: number): void {
  writeFileSync(join(userDataPath, 'mobile-ws-fallback-port.json'), JSON.stringify({ port }))
}

async function startDesktop(defaultPort: number, listenPortSetting: number | null) {
  const runtime = new OrcaRuntimeService()
  const server = new OrcaRuntimeRpcServer({
    runtime,
    methods: STATUS_METHODS,
    userDataPath,
    enableWebSocket: true,
    wsPort: defaultPort,
    listenPortSetting
  })
  cleanups.push(() => server.stop())
  await server.start()
  return { runtime, server }
}

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-listen-port-'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  rmSync(userDataPath, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('desktop listening port', () => {
  it('binds the pinned port ahead of the default and a saved fallback', async () => {
    const [defaultPort, savedPort, pinnedPort] = [
      await freePort(),
      await freePort(),
      await freePort()
    ]
    saveFallbackPort(savedPort)

    const { server } = await startDesktop(defaultPort, pinnedPort)

    expect(server.getWebSocketEndpoint()).toBe(`ws://127.0.0.1:${pinnedPort}`)
  })

  it('listens nowhere when the pinned port is taken, and keeps serving the CLI', async () => {
    const { port: pinnedPort } = await occupy(0)
    saveFallbackPort(await freePort())

    const { runtime, server } = await startDesktop(await freePort(), pinnedPort)

    expect(server.getWebSocketEndpoint()).toBeNull()
    expect(server.getListenPortStatus()).toMatchObject({
      boundPort: null,
      pinnedPortUnavailable: true
    })
    const local = createRuntimeTransportMetadata(
      userDataPath,
      process.pid,
      process.platform,
      runtime.getRuntimeId()
    ).endpoint
    const reply = await sendRequest(local, {
      id: 'cli',
      authToken: readRuntimeMetadata(userDataPath)!.authToken,
      method: 'status.get'
    })
    expect(reply).toMatchObject({ id: 'cli', ok: true })
  })

  it('still starts Orca Relay when the pinned port is taken', async () => {
    const { port: pinnedPort } = await occupy(0)
    const { server } = await startDesktop(await freePort(), pinnedPort)
    const cloudAuth = getOrcaCloudAuthConfig(
      { ORCA_CLOUD_API_URL: 'http://127.0.0.1:9', ORCA_CLOUD_CLIENT_ID: 'test' },
      false,
      false
    )
    if (!cloudAuth.configured) {
      throw new Error('expected a cloud auth config')
    }
    const installer = createDesktopRelayServiceInstaller({
      runtimeRpc: server,
      whenNetworkReady: Promise.resolve(),
      isFenced: () => false,
      create: () =>
        new DesktopRelayService({
          authConfig: cloudAuth.config,
          userDataPath,
          appVersion: '0.0.0-test',
          runtimeRpc: server,
          onStatus: () => {}
        }),
      onInstalled: (service) => cleanups.push(async () => service.stop())
    })

    await expect(installer.ensure()).resolves.toBe(true)
  })

  // Only Linux routes all of 127/8 to loopback, which lets a second address hold the port.
  it.skipIf(process.platform !== 'linux')(
    'stays on the pinned port when pairing cannot widen it to the network',
    async () => {
      const pinnedPort = await freePort()
      const { server } = await startDesktop(await freePort(), pinnedPort)
      await occupy(pinnedPort, '127.0.0.2')

      await expect(server.ensureNetworkExposure()).rejects.toMatchObject({
        code: 'pinned_port_unavailable'
      })

      expect(server.getWebSocketEndpoint()).toBe(`ws://127.0.0.1:${pinnedPort}`)
      expect(server.getListenPortStatus()?.pinnedPortUnavailable).toBe(false)
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'reports the new port when pairing moves an unpinned listener',
    async () => {
      const defaultPort = await freePort()
      const { server } = await startDesktop(defaultPort, null)
      await occupy(defaultPort, '127.0.0.2')
      const reportedPorts: (number | null | undefined)[] = []
      server.setOnPairedDevicesChanged(() =>
        reportedPorts.push(server.getListenPortStatus()?.boundPort)
      )

      await server.ensureNetworkExposure()

      expect(reportedPorts).toEqual([expect.any(Number)])
      expect(reportedPorts).not.toEqual([defaultPort])
    }
  )

  it('still prefers the saved fallback when unset', async () => {
    const savedPort = await freePort()
    saveFallbackPort(savedPort)

    const { server } = await startDesktop(await freePort(), null)

    expect(server.getWebSocketEndpoint()).toBe(`ws://127.0.0.1:${savedPort}`)
  })

  it('still moves off a taken default port when unset', async () => {
    const { port: defaultPort } = await occupy(0)

    const { server } = await startDesktop(defaultPort, null)

    const endpoint = server.getWebSocketEndpoint()
    expect(endpoint).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/u)
    expect(endpoint).not.toBe(`ws://127.0.0.1:${defaultPort}`)
  })
})
