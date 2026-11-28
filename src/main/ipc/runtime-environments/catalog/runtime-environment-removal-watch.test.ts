import '../../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { RemoteRuntimeSharedControlConnection } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import {
  closeSharedControlTestServers,
  createSharedControlTestServer,
  type SharedControlTestServer
} from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-test-server'
import { getPreferredPairedRuntimeConnection } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { readEnvironmentStoreRecords } from '../../../../shared/remote-runtime/host-store/runtime-environment-registry'
import {
  addEnvironmentFromPairingCode,
  removeEnvironment
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getEnvironmentStorePath } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import {
  addWslHostEnvironment,
  removeWslHostEnvironment
} from '../../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import { encodePairingOffer } from '../../../../shared/remote-runtime/pairing/pairing'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  closeRemoteRuntimeRequestConnection,
  getRemoteRuntimeSharedControlDiagnostics,
  listCachedRuntimeEnvironmentIds,
  sendRemoteRuntimeSharedControlRequest
} from '../connections/runtime-environment-request-connections'

const { getPathMock } = vi.hoisted(() => ({ getPathMock: vi.fn() }))

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: getPathMock },
  ipcMain: {
    handle: vi.fn(),
    on: vi.fn(),
    removeHandler: vi.fn(),
    removeAllListeners: vi.fn()
  }
}))

import { watchRemovedRuntimeEnvironmentTransports } from '../runtime-environments'

const LONGER_THAN_THE_IDLE_RECONNECT_LADDER_MS = 10 * 60_000
const WSL_ID = 'wsl:ubuntu'

let userDataPath: string
let stopWatching: (() => void) | null = null

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-removed-servers-'))
  getPathMock.mockReturnValue(userDataPath)
  // A ready socket declares this desktop's account, which reads the app's userData path.
  setAppEnvironment({
    getPath: () => userDataPath,
    getAppPath: () => userDataPath,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    getCliLauncherPath: () => null,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
})

afterEach(async () => {
  stopWatching?.()
  stopWatching = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const environmentId of listCachedRuntimeEnvironmentIds()) {
    closeRemoteRuntimeRequestConnection(environmentId)
  }
  await closeSharedControlTestServers()
  rmSync(userDataPath, { recursive: true, force: true })
})

describe('a server removed from the saved list', () => {
  it('has its reconnecting socket closed and is never dialed again', async () => {
    const server = await createSharedControlTestServer()
    const { id } = await connect(server)
    await watch()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    server.closeClients()
    await vi.waitFor(
      () => expect(getRemoteRuntimeSharedControlDiagnostics(id)?.state).toBe('reconnecting'),
      { interval: 1 }
    )

    await removeEnvironment(userDataPath, id)

    await vi.waitFor(() => expect(getRemoteRuntimeSharedControlDiagnostics(id)).toBeNull(), {
      interval: 1,
      timeout: 15_000
    })
    const dialsAtRetirement = server.connectionCount()
    await vi.advanceTimersByTimeAsync(LONGER_THAN_THE_IDLE_RECONNECT_LADDER_MS)
    expect(server.connectionCount()).toBe(dialsAtRetirement)
  })

  it('is closed when another process rewrites the registry, as `orca environment rm` does', async () => {
    const removed = await connect(await createSharedControlTestServer())
    const saved = await connect(await createSharedControlTestServer(), 'saved')
    await watch()
    const storePath = getEnvironmentStorePath(userDataPath)
    const records = JSON.parse(readFileSync(storePath, 'utf8')) as {
      environments: { id: string }[]
    }

    writeFileSync(
      storePath,
      JSON.stringify({
        ...records,
        environments: records.environments.filter((entry) => entry.id !== removed.id)
      })
    )

    await vi.waitFor(
      () => expect(getRemoteRuntimeSharedControlDiagnostics(removed.id)).toBeNull(),
      { timeout: 15_000 }
    )
    expect(getRemoteRuntimeSharedControlDiagnostics(saved.id)?.state).toBe('ready')
  })

  it('closes a socket a call opens after the removal, after at most one dial', async () => {
    const server = await createSharedControlTestServer()
    const environment = await addEnvironmentFromPairingCode(userDataPath, {
      name: 'pool',
      pairingCode: encodePairingOffer(server.offer)
    })
    const resolvedBeforeRemoval = getPreferredPairedRuntimeConnection(environment)
    await watch()
    await removeEnvironment(userDataPath, environment.id)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    void statusGet(environment.id, resolvedBeforeRemoval).catch(() => {})

    await vi.waitFor(
      () => expect(getRemoteRuntimeSharedControlDiagnostics(environment.id)).toBeNull(),
      { interval: 1, timeout: 15_000 }
    )
    await vi.advanceTimersByTimeAsync(LONGER_THAN_THE_IDLE_RECONNECT_LADDER_MS)
    expect(server.connectionCount()).toBeLessThanOrEqual(1)
  })

  it('keeps a WSL distro re-added under its id while a removal reconcile is in flight', async () => {
    const server = await createSharedControlTestServer()
    const other = await createSharedControlTestServer()
    const otherEnvironment = await addEnvironmentFromPairingCode(userDataPath, {
      name: 'other',
      pairingCode: encodePairingOffer(other.offer)
    })
    const pairing = await addWsl(server)
    expect((await statusGet(WSL_ID, pairing)).ok).toBe(true)
    await watch()

    // Queued in this order on the store worker: removal, a reconcile read, the re-add.
    const removal = removeWslHostEnvironment(userDataPath, WSL_ID)
    const openedOther = statusGet(
      otherEnvironment.id,
      getPreferredPairedRuntimeConnection(otherEnvironment)
    )
    const readded = addWsl(server)
    await Promise.all([removal, openedOther, readded])

    await expect(statusGet(WSL_ID, await readded)).resolves.toMatchObject({ ok: true })
    await settle()
    expect(getRemoteRuntimeSharedControlDiagnostics(WSL_ID)?.state).toBe('ready')
  })

  it('connects at once when another process saves the same id again', async () => {
    const server = await createSharedControlTestServer()
    const { id, pairing } = await connect(server)
    const registryWithServer = readFileSync(getEnvironmentStorePath(userDataPath))
    await watch()
    await removeEnvironment(userDataPath, id)
    await vi.waitFor(() => expect(getRemoteRuntimeSharedControlDiagnostics(id)).toBeNull(), {
      timeout: 15_000
    })

    writeFileSync(getEnvironmentStorePath(userDataPath), registryWithServer)

    await expect(statusGet(id, pairing)).resolves.toMatchObject({ ok: true })
    await settle()
    expect(getRemoteRuntimeSharedControlDiagnostics(id)?.state).toBe('ready')
  })

  it('keeps every connection while the registry is unreadable, then closes the removed one', async () => {
    const removed = await connect(await createSharedControlTestServer())
    const saved = await connect(await createSharedControlTestServer(), 'saved')
    const storePath = getEnvironmentStorePath(userDataPath)
    await removeEnvironment(userDataPath, removed.id)
    const afterRemoval = readFileSync(storePath)
    writeFileSync(storePath, '{not json')

    await watch()
    expect(getRemoteRuntimeSharedControlDiagnostics(removed.id)?.state).toBe('ready')

    writeFileSync(storePath, afterRemoval)
    await vi.waitFor(
      () => expect(getRemoteRuntimeSharedControlDiagnostics(removed.id)).toBeNull(),
      { timeout: 15_000 }
    )
    expect(getRemoteRuntimeSharedControlDiagnostics(saved.id)?.state).toBe('ready')
  })

  it('retries a socket close that failed, without waiting for another registry write', async () => {
    const { id } = await connect(await createSharedControlTestServer())
    vi.spyOn(RemoteRuntimeSharedControlConnection.prototype, 'close').mockImplementationOnce(() => {
      throw new Error('socket busy')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await removeEnvironment(userDataPath, id)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await watch()
    expect(getRemoteRuntimeSharedControlDiagnostics(id)?.state).toBe('ready')

    await vi.advanceTimersByTimeAsync(1_000)

    await vi.waitFor(() => expect(getRemoteRuntimeSharedControlDiagnostics(id)).toBeNull(), {
      interval: 1,
      timeout: 15_000
    })
  })

  it('drops a pending retry once the server is saved again, leaving its connection open', async () => {
    const { id } = await connect(await createSharedControlTestServer())
    const registryWithServer = readFileSync(getEnvironmentStorePath(userDataPath))
    const close = vi
      .spyOn(RemoteRuntimeSharedControlConnection.prototype, 'close')
      .mockImplementation(() => {
        throw new Error('socket busy')
      })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await removeEnvironment(userDataPath, id)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await watch()

    writeFileSync(getEnvironmentStorePath(userDataPath), registryWithServer)
    close.mockRestore()
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    await vi.advanceTimersByTimeAsync(LONGER_THAN_THE_IDLE_RECONNECT_LADDER_MS)
    await settle()

    expect(getRemoteRuntimeSharedControlDiagnostics(id)?.state).toBe('ready')
  })
})

/** Installs the production watch and waits for its first reconcile. */
async function watch(): Promise<void> {
  stopWatching = watchRemovedRuntimeEnvironmentTransports(userDataPath)
  await settle()
}

/** The store worker answers in order, so a later read returning means earlier reads have too. */
async function settle(): Promise<void> {
  await readEnvironmentStoreRecords(userDataPath).catch(() => undefined)
  await new Promise<void>((resolve) => setImmediate(resolve))
}

async function connect(
  server: SharedControlTestServer,
  name = 'pool'
): Promise<{ id: string; pairing: PairedRuntimeConnection }> {
  const environment = await addEnvironmentFromPairingCode(userDataPath, {
    name,
    pairingCode: encodePairingOffer(server.offer)
  })
  const pairing = getPreferredPairedRuntimeConnection(environment)
  expect((await statusGet(environment.id, pairing)).ok).toBe(true)
  return { id: environment.id, pairing }
}

async function addWsl(server: SharedControlTestServer): Promise<PairedRuntimeConnection> {
  const environment = await addWslHostEnvironment(userDataPath, {
    id: WSL_ID,
    name: 'Ubuntu (WSL)',
    pairingCode: encodePairingOffer(server.offer),
    record: {
      kind: 'wsl',
      distro: 'Ubuntu',
      distroId: '0e3a7f2c-1b4d-4c5e-9f60-7a8b9c0d1e2f',
      localPort: Number(new URL(server.offer.endpoint).port),
      remotePort: 6768
    }
  })
  return getPreferredPairedRuntimeConnection(environment)
}

function statusGet(environmentId: string, pairing: PairedRuntimeConnection) {
  return sendRemoteRuntimeSharedControlRequest(
    environmentId,
    pairing,
    'status.get',
    undefined,
    1_000
  )
}
