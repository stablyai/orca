import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { REMOTE_SERVER_UPDATE_CAPABILITY } from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { getRuntimeServerProblemLine } from '@/components/settings/runtime-environments/server-rows/runtime-server-row-meta'
import { getRuntimeServerVersionText } from '@/components/settings/runtime-environments/server-rows/runtime-server-row-presentation'
import { createTestStore } from '../../testing/app-store-test-fixture'

const ID = 'env-test'
const APP_VERSION = '1.3.0'

const SERVER: PublicKnownRuntimeEnvironment = {
  id: ID,
  name: 'example-server',
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [
    { id: 'ws', kind: 'websocket', label: 'WebSocket', endpoint: 'ws://192.0.2.50:6768' }
  ],
  preferredEndpointId: 'ws'
}

type Host = { runtimeId: string; appVersion: string; updater?: boolean }
type Store = ReturnType<typeof createTestStore>

function runtimeStatus({ runtimeId, appVersion, updater = false }: Host): RuntimeStatus {
  const { result } = createCompatibleRuntimeStatusResponse(runtimeId)
  return updater
    ? {
        ...result,
        appVersion,
        capabilities: [...(result.capabilities ?? []), REMOTE_SERVER_UPDATE_CAPABILITY],
        remoteUpdateSupport: { installMode: 'interactive', automatic: true, reason: 'available' }
      }
    : { ...result, appVersion }
}

type Held = { release: () => void; released: boolean }

/** status.get answers, each held until the test releases it, so their order is explicit. */
const statusReads: Held[] = []
/** Host updater calls (updater.check and friends), held the same way. */
const updaterCalls: (Held & { method: string; params: unknown })[] = []
let listed: PublicKnownRuntimeEnvironment[] = [SERVER]
/** What the next status.get will report. */
let nextHost: Host | Error = { runtimeId: 'runtime-old', appVersion: '1.2.0' }
/** What the next updater call will answer; by default the host's updater refuses. */
let nextUpdaterReply: (method: string) => unknown = () => ({
  id: 'updater',
  ok: false,
  error: { code: 'remote_update_failed', message: 'Download failed' }
})
let versionReply: () => Promise<string> = async () => APP_VERSION

function hold<T>(answer: () => T | Error): { promise: Promise<T>; held: Held } {
  let release = (): void => {}
  const promise = new Promise<T>((resolve, reject) => {
    release = () => {
      const value = answer()
      if (value instanceof Error) {
        reject(value)
      } else {
        resolve(value)
      }
    }
  })
  const held: Held = {
    released: false,
    release: () => {
      if (!held.released) {
        held.released = true
        release()
      }
    }
  }
  return { promise, held }
}

beforeEach(() => {
  statusReads.length = 0
  updaterCalls.length = 0
  listed = [SERVER]
  nextHost = { runtimeId: 'runtime-old', appVersion: '1.2.0' }
  nextUpdaterReply = () => ({
    id: 'updater',
    ok: false,
    error: { code: 'remote_update_failed', message: 'Download failed' }
  })
  versionReply = async () => APP_VERSION
  vi.stubGlobal('window', {
    setTimeout: (callback: () => void) => setTimeout(callback, 0),
    api: {
      runtimeEnvironments: {
        list: async () => listed,
        getStatus: () => {
          const host = nextHost
          const { promise, held } = hold(() =>
            host instanceof Error ? host : { id: 'status', ok: true, result: runtimeStatus(host) }
          )
          statusReads.push(held)
          return promise
        },
        call: ({ method, params }: { method: string; params?: unknown }) => {
          const reply = nextUpdaterReply
          const { promise, held } = hold(() => reply(method))
          updaterCalls.push({ ...held, method, params })
          // Keep the held flag shared with the pushed record.
          const record = updaterCalls.at(-1)!
          record.release = () => {
            record.released = true
            held.release()
          }
          return promise
        }
      },
      updater: { getVersion: () => versionReply() }
    }
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

async function flush(): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    await Promise.resolve()
  }
}

/** Releases every held answer, including ones they cause, until nothing is left. */
async function releaseAll(): Promise<void> {
  for (;;) {
    const open = [...statusReads, ...updaterCalls].filter((held) => !held.released)
    if (open.length === 0) {
      return
    }
    for (const held of open) {
      held.release()
    }
    await flush()
  }
}

function publishHost(store: Store, runtimeId: string | null): void {
  const status: RuntimeEnvironmentStatus = {
    status:
      runtimeId === null ? null : runtimeStatus({ runtimeId, appVersion: 'reported-elsewhere' }),
    checkedAt: 1
  }
  store.setState({ runtimeStatusByEnvironmentId: new Map([[ID, status]]) })
}

const entryOf = (store: Store) => store.getState().remoteServerUpdates.get(ID)

/** What the settings row shows for this server, read from the shared entry. */
function rowLine(store: Store): string | null {
  const remoteUpdate = entryOf(store)
  const problem = getRuntimeServerProblemLine({
    environment: { lastUsedAt: null },
    row: {
      accessRevoked: false,
      serverReplaced: false,
      problem: null,
      probeFailed: false,
      compatibilityBlocked: false
    },
    remoteUpdate,
    managedStatusError: null,
    managedSummary: null,
    address: '192.0.2.50:6768'
  })
  return problem?.text ?? getRuntimeServerVersionText(remoteUpdate, null)
}

async function refreshed(host: Host, options?: { includePrerelease: boolean }): Promise<Store> {
  const store = createTestStore()
  publishHost(store, host.runtimeId)
  nextHost = host
  const refresh = store.getState().refreshRemoteServerUpdates(options)
  await flush()
  await releaseAll()
  await refresh
  return store
}

/** Starts a refresh and leaves its status read held; returns the held read and the refresh. */
async function heldRefresh(store: Store, host: Host): Promise<{ read: Held; done: Promise<void> }> {
  nextHost = host
  const done = store.getState().refreshRemoteServerUpdates()
  await flush()
  return { read: statusReads.at(-1)!, done }
}

/** As the managed row does after Update or Update anyway settles. */
/** Starts the check and lets it reach its held status read; returns the check still running. */
async function afterUpdate(store: Store, host: Host | Error): Promise<{ done: Promise<void> }> {
  nextHost = host
  const done = store.getState().recheckRemoteServerUpdate(ID)
  await flush()
  return { done }
}

describe('the shared update entry after an update settles', () => {
  it('returns every surface to the version once the updated host is read', async () => {
    const store = await refreshed({ runtimeId: 'runtime-old', appVersion: '1.2.0' })
    expect(entryOf(store)?.phase).toBe('manual')
    expect(rowLine(store)).toBe('Update Orca on the server host')

    const { done: check } = await afterUpdate(store, {
      runtimeId: 'runtime-new',
      appVersion: APP_VERSION
    })
    await releaseAll()
    await check

    expect(entryOf(store)).toMatchObject({
      phase: 'current',
      currentVersion: APP_VERSION,
      runtimeId: 'runtime-new'
    })
    expect(rowLine(store)).toBe(`v${APP_VERSION}`)
    // A second consumer of the same entry: Update all has nothing left to start.
    await store.getState().startRemoteServerUpdates()
    expect(entryOf(store)?.phase).toBe('current')
    expect(store.getState().remoteServerUpdatesRunning).toBe(false)
  })

  it('reads nothing new while the host is unchanged', async () => {
    const store = await refreshed({ runtimeId: 'runtime-old', appVersion: '1.2.0' })
    const { done: check } = await afterUpdate(store, {
      runtimeId: 'runtime-old',
      appVersion: '1.2.0'
    })
    await releaseAll()
    await check
    expect(rowLine(store)).toBe('Update Orca on the server host')
  })

  it('keeps a newer update failure when the check answers after it', async () => {
    const updater = { updater: true, appVersion: '1.2.0' }
    const store = await refreshed({ runtimeId: 'runtime-old', ...updater })
    expect(entryOf(store)?.phase).toBe('available')
    const { done: check } = await afterUpdate(store, {
      runtimeId: 'runtime-new',
      ...updater,
      appVersion: APP_VERSION
    })
    const heldCheck = statusReads.at(-1)!

    const update = store.getState().startRemoteServerUpdates([ID])
    await flush()
    updaterCalls.at(-1)!.release()
    await update
    expect(entryOf(store)?.phase).toBe('failed')

    heldCheck.release()
    await check
    expect(entryOf(store)?.phase).toBe('failed')
    expect(rowLine(store)).toBe('Update failed')
  })

  it('yields to a refresh result written after it began', async () => {
    const store = await refreshed({ runtimeId: 'runtime-old', appVersion: '1.2.0' })
    const { done: check } = await afterUpdate(store, {
      runtimeId: 'runtime-new',
      appVersion: APP_VERSION
    })
    const heldCheck = statusReads.at(-1)!
    const refresh = await heldRefresh(store, { runtimeId: 'runtime-new', appVersion: '1.2.5' })
    refresh.read.release()
    await refresh.done
    heldCheck.release()
    await check
    expect(entryOf(store)).toMatchObject({ phase: 'manual', currentVersion: '1.2.5' })
  })

  it('drops a check that began before the server was removed and added again', async () => {
    const store = await refreshed({ runtimeId: 'runtime-old', appVersion: '1.2.0' })
    const { done: check } = await afterUpdate(store, {
      runtimeId: 'runtime-new',
      appVersion: APP_VERSION
    })
    const stale = statusReads.at(-1)!

    listed = []
    await store.getState().refreshRemoteServerUpdates()
    expect(store.getState().remoteServerUpdates.has(ID)).toBe(false)
    listed = [SERVER]
    const readded = await heldRefresh(store, { runtimeId: 'runtime-new', appVersion: '1.2.5' })

    stale.release()
    await check
    expect(entryOf(store)?.phase).not.toBe('current')
    readded.read.release()
    await readded.done
    expect(entryOf(store)).toMatchObject({ phase: 'manual', currentVersion: '1.2.5' })
  })

  it('drops a check when the server was paired again under the same ID', async () => {
    const store = await refreshed({ runtimeId: 'runtime-old', appVersion: '1.2.0' })
    const { done: check } = await afterUpdate(store, {
      runtimeId: 'runtime-new',
      appVersion: APP_VERSION
    })
    store.setState({
      runtimeEnvironments: store
        .getState()
        .runtimeEnvironments.map((environment) =>
          environment.id === ID ? { ...environment, pairingRevision: 2 } : environment
        )
    })
    await releaseAll()
    await check
    expect(entryOf(store)?.phase).toBe('manual')
  })

  it('keeps the entry when the host cannot be reached or the check cannot run', async () => {
    const store = await refreshed({ runtimeId: 'runtime-old', appVersion: '1.2.0' })
    const { done: unreachable } = await afterUpdate(store, new Error('connection lost'))
    await releaseAll()
    await unreachable
    expect(entryOf(store)?.phase).toBe('manual')

    versionReply = async () => {
      throw new Error('version unavailable')
    }
    // Resolves rather than rejecting: nothing escapes as an unhandled rejection.
    await expect(
      afterUpdate(store, { runtimeId: 'runtime-new', appVersion: APP_VERSION }).then(
        ({ done }) => done
      )
    ).resolves.toBeUndefined()
    expect(entryOf(store)?.phase).toBe('manual')
  })

  it('reads a host that rolled back during an update that then failed (RS-04)', async () => {
    const updater = { updater: true, appVersion: '1.2.0' }
    const store = await refreshed({ runtimeId: 'runtime-old', ...updater })
    const update = store.getState().startRemoteServerUpdates([ID])
    await flush()
    // The host restarts on a rolled-back build while the update is running.
    nextHost = { runtimeId: 'runtime-rolled-back', ...updater, appVersion: '1.1.0' }
    publishHost(store, 'runtime-rolled-back')
    await flush()
    const readsDuringUpdate = statusReads.length
    updaterCalls.at(-1)!.release()
    await update
    await flush()
    expect(statusReads.length).toBe(readsDuringUpdate + 1)
    await releaseAll()
    expect(entryOf(store)).toMatchObject({
      phase: 'available',
      currentVersion: '1.1.0',
      runtimeId: 'runtime-rolled-back'
    })
  })

  it('does not read again after a failed update when the host did not move', async () => {
    const updater = { updater: true, appVersion: '1.2.0' }
    const store = await refreshed({ runtimeId: 'runtime-old', ...updater })
    const update = store.getState().startRemoteServerUpdates([ID])
    await flush()
    const readsDuringUpdate = statusReads.length
    updaterCalls.at(-1)!.release()
    await update
    await flush()
    expect(statusReads.length).toBe(readsDuringUpdate)
    expect(entryOf(store)?.phase).toBe('failed')
  })

  it('does not re-check when only the host status changes', async () => {
    const store = await refreshed({ runtimeId: 'runtime-old', appVersion: '1.2.0' })
    const reads = statusReads.length
    publishHost(store, null)
    publishHost(store, 'runtime-new')
    await flush()
    expect(statusReads).toHaveLength(reads)
  })
})
