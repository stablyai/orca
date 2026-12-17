import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { ClientHostedBrowserRowsEvent } from '../../../../shared/browser/client-hosting/client-hosted-browser-rows'
import { rehydrateClientHostedBrowserPages } from '../../browser/client-pages/client-hosted-browser-page-persistence'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { OrcaRuntimeService } from '../../orca-runtime'
import { DeviceRegistry } from './pairing/device-registry'
import { readRuntimeMetadata, writeRuntimeMetadata } from './runtime-metadata'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { DesktopRuntimeRpcServer } from './runtime-rpc-desktop'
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

it('never binds a fallback when the occupied port probe triggers desktop stop', async () => {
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
  const desktop = new DesktopRuntimeRpcServer(
    {
      userDataPath,
      runtime: new OrcaRuntimeService(),
      enableWebSocket: true,
      wsPort: address.port
    },
    null,
    (server) => {
      candidate = server
    }
  )
  try {
    await desktop.start()
    let stopping: Promise<void> | undefined
    owner.once('connection', () => {
      stopping = desktop.stop()
    })
    await expect(desktop.pairing()).rejects.toThrow('stopping')
    expect(stopping).toBeDefined()
    await stopping
    expect(candidate?.getBoundWebSocketHost()).toBeNull()
    expect(desktop.current).toBeUndefined()
    expect(readRuntimeMetadata(userDataPath)?.transports).toHaveLength(1)
  } finally {
    owner.close()
    await desktop.stop()
    await rm(userDataPath, { recursive: true, force: true })
  }
})

it.each(['desktop', 'orcad'])(
  'delivers restored owner pages once after early hydration on %s',
  async (mode) => {
    const userDataPath = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
    const runtime = new OrcaRuntimeService()
    const device = new DeviceRegistry(userDataPath).addDevice('Owner laptop', 'runtime')
    const events: ClientHostedBrowserRowsEvent[] = []
    runtime.setNotifier({
      clientHostedBrowserRowsChanged: (event) => events.push(event),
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
        : new OrcaRuntimeRpcServer(options)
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
      await server.start()
      if (server instanceof DesktopRuntimeRpcServer) {
        await server.pairing()
      }
      expect(events).toMatchObject([
        {
          worktreeId: 'workspace',
          rows: [{ browserPageId: 'page', title: 'Restored', hostAbsent: true }]
        }
      ])
    } finally {
      runtime.setNotifier(null)
      await server.stop()
      await rm(userDataPath, { recursive: true, force: true })
    }
  }
)
