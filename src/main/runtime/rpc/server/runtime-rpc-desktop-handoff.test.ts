import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import type { ClientHostedBrowserRowsEvent } from '../../../../shared/browser/client-hosting/client-hosted-browser-rows'
import { rehydrateClientHostedBrowserPages } from '../../browser/client-pages/client-hosted-browser-page-persistence'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { OrcaRuntimeService } from '../../orca-runtime'
import { DeviceRegistry } from './pairing/device-registry'
import {
  clearRuntimeMetadataIfOwned,
  readRuntimeMetadata,
  writeRuntimeMetadata
} from './runtime-metadata'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { DesktopRuntimeRpcServer } from './runtime-rpc-desktop'
import { createRuntimeTransportMetadata } from './runtime-rpc-socket-metadata'
import { sendRequest } from './runtime-rpc-test-harness'

it('preserves a sibling taking discovery during late pairing, widening and reclaim', async () => {
  const userDataPath = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
  const runtime = new OrcaRuntimeService()
  const options = { userDataPath, runtime, enableWebSocket: true, wsPort: 0 }
  const desktop = new DesktopRuntimeRpcServer(options, null, () => {})
  const sibling = new DesktopRuntimeRpcServer(
    { ...options, runtime: new OrcaRuntimeService() },
    null,
    () => {}
  )
  try {
    await sibling.start()
    const owner = readRuntimeMetadata(userDataPath)!
    await desktop.start()
    const original = readRuntimeMetadata(userDataPath)!
    const startedAt = runtime.getStartedAt()
    const handoff = () => {
      vi.spyOn(runtime, 'getStartedAt').mockImplementationOnce(() => {
        writeRuntimeMetadata(userDataPath, owner)
        return startedAt
      })
    }
    handoff()
    const server = await desktop.pairing()
    expect(readRuntimeMetadata(userDataPath)).toEqual(owner)

    writeRuntimeMetadata(userDataPath, original)
    handoff()
    await server.ensureNetworkExposure()
    expect(readRuntimeMetadata(userDataPath)).toEqual(owner)

    writeRuntimeMetadata(userDataPath, { ...original, pid: -1 })
    handoff()
    await server.checkRuntimeMetadataOwnership()
    const current = readRuntimeMetadata(userDataPath)!
    expect(current).toEqual(owner)
    const status = await sendRequest(current.transports[0]!.endpoint, {
      id: 'status',
      method: 'status.get',
      authToken: current.authToken
    })
    expect(status).toMatchObject({ ok: true, _meta: { runtimeId: owner.runtimeId } })
  } finally {
    await Promise.all([desktop.stop(), sibling.stop()])
    await rm(userDataPath, { recursive: true, force: true })
  }
})

it('excludes a competing writer during file staging and releases after a failed write', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
  const owner = {
    pid: process.pid,
    runtimeId: 'owner',
    authToken: 'one',
    startedAt: 1,
    transports: []
  }
  const sibling = { ...owner, runtimeId: 'sibling', authToken: 'two' }
  try {
    writeRuntimeMetadata(path, owner)
    const refresh = {
      ...owner,
      get authToken() {
        writeRuntimeMetadata(path, sibling)
        return owner.authToken
      }
    }
    expect(() => writeRuntimeMetadata(path, refresh, owner)).toThrow(/locked|busy/i)
    expect(readRuntimeMetadata(path)).toEqual(owner)
    writeRuntimeMetadata(path, sibling)
    expect(readRuntimeMetadata(path)).toEqual(sibling)
  } finally {
    await rm(path, { recursive: true, force: true })
  }
})

it.each(['startup', 'late pairing'])(
  'preserves discovery if a port probe cancels %s',
  async (phase) => {
    const userDataPath = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
    const owner = createServer((socket) => socket.end())
    await new Promise<void>((resolve, reject) => {
      owner.once('error', reject)
      owner.listen(0, '127.0.0.1', resolve)
    })
    const address = owner.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected a TCP listener')
    }
    let candidate: OrcaRuntimeRpcServer | undefined
    const runtime = new OrcaRuntimeService()
    const sibling = new DesktopRuntimeRpcServer(
      { userDataPath, runtime: new OrcaRuntimeService(), enableWebSocket: true, wsPort: 0 },
      null,
      () => {}
    )
    const desktop = new DesktopRuntimeRpcServer(
      {
        userDataPath,
        runtime,
        enableWebSocket: true,
        wsPort: address.port
      },
      null,
      (server) => {
        candidate = server
      }
    )
    try {
      if (phase === 'startup') {
        await sibling.start()
        new DeviceRegistry(userDataPath).addDevice('Laptop', 'runtime')
      } else {
        await desktop.start()
      }
      const original = readRuntimeMetadata(userDataPath)!
      let stopping: Promise<void> | undefined
      owner.once('connection', () => {
        stopping = desktop.stop()
      })
      const start = phase === 'startup' ? desktop.start() : desktop.pairing()
      await expect(start).rejects.toThrow('stopping')
      expect(stopping).toBeDefined()
      await stopping
      expect(candidate?.getBoundWebSocketHost()).toBeNull()
      expect(desktop.current).toBeUndefined()
      if (phase === 'startup') {
        await clearRuntimeMetadataIfOwned(userDataPath, process.pid, runtime.getRuntimeId())
        const stopped = createRuntimeTransportMetadata(
          userDataPath,
          process.pid,
          process.platform,
          runtime.getRuntimeId()
        )
        await expect(
          sendRequest(stopped.endpoint, { id: 'probe', method: 'status.get' })
        ).rejects.toThrow()
        const status = await sendRequest(original.transports[0]!.endpoint, {
          id: 'status',
          method: 'status.get',
          authToken: original.authToken
        })
        expect(status).toMatchObject({ ok: true, _meta: { runtimeId: original.runtimeId } })
      }
      expect(readRuntimeMetadata(userDataPath)).toEqual(original)
    } finally {
      owner.close()
      await Promise.all([desktop.stop(), sibling.stop()])
      await rm(userDataPath, { recursive: true, force: true })
    }
  }
)

it.each(['desktop', 'orcad', 'candidate'])(
  'publishes restored owner pages only for a committed, live %s session',
  async (mode) => {
    const userDataPath = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
    const runtime = new OrcaRuntimeService()
    const device = new DeviceRegistry(userDataPath).addDevice('Owner laptop', 'runtime')
    const events: ClientHostedBrowserRowsEvent[] = []
    runtime.setNotifier({
      clientHostedBrowserRowsChanged: (event) => {
        events.push(event)
        throw new Error('Browser row observer failed')
      },
      worktreesChanged() {},
      reposChanged() {},
      activateWorktree() {},
      createTerminal() {},
      splitTerminal() {},
      renameTerminal() {},
      focusTerminal() {},
      closeTerminal() {},
      terminalFitOverrideChanged() {},
      terminalDriverChanged() {}
    })
    const options = { userDataPath, runtime, enableWebSocket: true, wsPort: 0 }
    const server =
      mode === 'desktop'
        ? new DesktopRuntimeRpcServer(options, null, () => {})
        : new OrcaRuntimeRpcServer({ ...options, fenceUntilCommitted: mode === 'candidate' })
    try {
      rehydrateClientHostedBrowserPages(getRuntimeBrowserPageRegistry(runtime), {
        now: () => 1000,
        isKnownWorktree: () => true,
        listWorkspaceSessions: () => [
          {
            activeRepoId: null,
            activeWorktreeId: 'workspace',
            activeTabId: null,
            tabsByWorktree: {},
            terminalLayoutsByTabId: {},
            clientHostedBrowserPagesByWorktree: {
              workspace: [
                {
                  v: 1,
                  workspaceId: 'workspace',
                  browserPageId: 'page',
                  browserProfileId: 'default',
                  title: 'Restored',
                  url: 'https://example.com/',
                  pairedDeviceId: device.deviceId,
                  savedAt: 900
                }
              ]
            }
          }
        ]
      })
      expect(runtime.listClientHostedBrowserRows()).toEqual([])
      const off = runtime.onBotShareHostKeyReady(() => runtime.republishClientHostedBrowserRows())
      if (mode === 'candidate' && server instanceof OrcaRuntimeRpcServer) {
        await server.start()
        expect(events).toEqual([])
        expect(runtime.listClientHostedBrowserRows()).toEqual([])
        await server.openCommittedAdmission()
      } else {
        const lock = new DatabaseSync(join(userDataPath, 'orca-runtime.json.lock'))
        try {
          lock.exec('BEGIN IMMEDIATE')
          await expect(server.start()).rejects.toThrow(/locked|busy/i)
          expect(events).toEqual([])
          expect(runtime.listClientHostedBrowserRows()).toEqual([])
        } finally {
          lock.close()
        }
        await server.start()
      }
      off()
      const active = server instanceof DesktopRuntimeRpcServer ? await server.pairing() : server
      expect(active.getWebSocketEndpoint()).toBeTruthy()
      expect(events).toMatchObject([
        {
          worktreeId: 'workspace',
          rows: [{ browserPageId: 'page', title: 'Restored', hostAbsent: true }]
        }
      ])
      const registry = active.getDeviceRegistry()!
      registry.updateLastSeen(device.deviceId)
      registry.updateLastSeenDeferred(device.deviceId)
      new DeviceRegistry(userDataPath).addDevice('Other', 'runtime')
      await server.stop()
      expect(events).toHaveLength(1)
      expect(runtime.listClientHostedBrowserRows()).toEqual([])
      if (server instanceof DesktopRuntimeRpcServer) {
        expect(server.current).toBeUndefined()
        await expect(server.pairing()).rejects.toThrow('stopping')
      }
    } finally {
      runtime.setNotifier(null)
      await server.stop()
      await rm(userDataPath, { recursive: true, force: true })
    }
  }
)

it.each([true, false])(
  'restarts an eager WebSocket session with serve options = %s',
  async (serve) => {
    const userDataPath = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
    const server = new OrcaRuntimeRpcServer({
      runtime: new OrcaRuntimeService(),
      userDataPath,
      enableWebSocket: true,
      wsPort: 0,
      ...(serve && {
        pinnedBindHost: '127.0.0.1',
        serveNetworkSources: { allowPublic: false, pairingAddress: null }
      })
    })
    try {
      await server.start()
      await server.stop()
      await server.start()
      expect(server.getWebSocketEndpoint()).toMatch(/^ws:\/\/127\.0\.0\.1:/)
      await server.ensureNetworkExposure()
      expect(server.getBoundWebSocketHost()).toBe(serve ? '127.0.0.1' : '0.0.0.0')
      expect(server.createPairingOffer({ address: '127.0.0.1' }).available).toBe(true)
    } finally {
      await server.stop()
      await rm(userDataPath, { recursive: true, force: true })
    }
  }
)
