import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  type RemoteServerUpdateInstallResult,
  type RemoteServerUpdaterSnapshot
} from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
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

const AUTOMATIC_SUPPORT = {
  installMode: 'interactive',
  automatic: true,
  reason: 'available'
} as const

function runtimeStatus({ runtimeId, appVersion, updater = false }: Host): RuntimeStatus {
  const { result } = createCompatibleRuntimeStatusResponse(runtimeId)
  return updater
    ? {
        ...result,
        appVersion,
        capabilities: [...(result.capabilities ?? []), REMOTE_SERVER_UPDATE_CAPABILITY],
        remoteUpdateSupport: AUTOMATIC_SUPPORT
      }
    : { ...result, appVersion }
}

function updaterSnapshot(status: UpdateStatus, host: Host): RemoteServerUpdaterSnapshot {
  return {
    appVersion: host.appVersion,
    runtimeId: host.runtimeId,
    support: AUTOMATIC_SUPPORT,
    status
  }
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
      updater: { getVersion: async () => APP_VERSION }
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

async function refreshed(host: Host): Promise<Store> {
  const store = createTestStore()
  nextHost = host
  const refresh = store.getState().refreshRemoteServerUpdates()
  await flush()
  await releaseAll()
  await refresh
  return store
}

describe('the shared update entry after an update settles', () => {
  it('returns row and Update all to agreement once refreshed after a managed update settles', async () => {
    const store = await refreshed({ runtimeId: 'runtime-old', appVersion: '1.2.0' })
    expect(entryOf(store)?.phase).toBe('manual')
    expect(rowLine(store)).toBe('Update Orca on the server host')

    const readsBefore = statusReads.length
    nextHost = { runtimeId: 'runtime-new', appVersion: APP_VERSION }
    const refresh = store.getState().refreshRemoteServerUpdates()
    await flush()
    await releaseAll()
    await refresh

    expect(statusReads.length).toBe(readsBefore + 1)
    expect(updaterCalls).toHaveLength(0)
    expect(entryOf(store)).toMatchObject({
      phase: 'current',
      currentVersion: APP_VERSION,
      runtimeId: 'runtime-new'
    })
    expect(rowLine(store)).toBe(`v${APP_VERSION}`)

    // A second consumer of the same entry: Update all has nothing left to start.
    const readsAfter = statusReads.length
    await store.getState().startRemoteServerUpdates()
    expect(entryOf(store)?.phase).toBe('current')
    expect(store.getState().remoteServerUpdatesRunning).toBe(false)
    expect(statusReads.length).toBe(readsAfter)
  })

  it('refreshes the shared entry after a dialog update succeeds', async () => {
    const initialHost: Host = { runtimeId: 'runtime-old', appVersion: '1.2.0', updater: true }
    const updatedHost: Host = { runtimeId: 'runtime-new', appVersion: APP_VERSION, updater: true }
    const store = await refreshed(initialHost)
    expect(entryOf(store)?.phase).toBe('available')

    let downloaded = false
    nextUpdaterReply = (method) => {
      if (method === 'updater.check') {
        return {
          id: 'updater',
          ok: true,
          result: updaterSnapshot(
            { state: 'available', version: APP_VERSION, changelog: null },
            initialHost
          )
        }
      }
      if (method === 'updater.download') {
        downloaded = true
        return {
          id: 'updater',
          ok: true,
          result: updaterSnapshot({ state: 'downloaded', version: APP_VERSION }, initialHost)
        }
      }
      if (method === 'updater.getStatus') {
        return {
          id: 'updater',
          ok: true,
          result: updaterSnapshot(
            downloaded
              ? { state: 'downloaded', version: APP_VERSION }
              : { state: 'available', version: APP_VERSION, changelog: null },
            initialHost
          )
        }
      }
      if (method === 'updater.install') {
        nextHost = updatedHost
        const result: RemoteServerUpdateInstallResult = {
          accepted: true,
          fromVersion: initialHost.appVersion,
          targetVersion: APP_VERSION,
          runtimeId: initialHost.runtimeId
        }
        return { id: 'updater', ok: true, result }
      }
      throw new Error(`Unexpected updater method: ${method}`)
    }

    const update = store.getState().startRemoteServerUpdates([ID])
    await flush()
    // Release check, poll, download, poll, install, and the replacement status read.
    for (let step = 0; step < 5; step += 1) {
      updaterCalls.at(-1)!.release()
      await flush()
    }
    const readsBeforeReplacement = statusReads.length
    statusReads.at(-1)!.release()
    await update
    await flush()

    const updaterCallsAtSettle = updaterCalls.length
    expect(statusReads.length).toBe(readsBeforeReplacement + 1)
    expect(store.getState().remoteServerUpdatesChecking).toBe(true)

    statusReads.at(-1)!.release()
    await flush()
    expect(updaterCalls).toHaveLength(updaterCallsAtSettle)
    expect(store.getState().remoteServerUpdatesChecking).toBe(false)
    expect(entryOf(store)).toMatchObject({
      phase: 'current',
      currentVersion: APP_VERSION,
      runtimeId: 'runtime-new'
    })
    expect(rowLine(store)).toBe(`v${APP_VERSION}`)
  })

  it('refreshes the shared entry after a dialog update fails', async () => {
    const updater = { updater: true, appVersion: '1.2.0' }
    const store = await refreshed({ runtimeId: 'runtime-old', ...updater })
    const update = store.getState().startRemoteServerUpdates([ID])
    await flush()

    // The host answers on a rolled-back build when the failed update settles.
    nextHost = { runtimeId: 'runtime-rolled-back', ...updater, appVersion: '1.1.0' }
    const readsBeforeSettle = statusReads.length
    const updaterCallsBeforeSettle = updaterCalls.length
    updaterCalls.at(-1)!.release()
    await update
    await flush()

    expect(statusReads.length).toBe(readsBeforeSettle + 1)
    expect(store.getState().remoteServerUpdatesChecking).toBe(true)

    statusReads.at(-1)!.release()
    await flush()
    expect(updaterCalls).toHaveLength(updaterCallsBeforeSettle)
    expect(store.getState().remoteServerUpdatesChecking).toBe(false)
    expect(entryOf(store)).toMatchObject({
      phase: 'available',
      currentVersion: '1.1.0',
      runtimeId: 'runtime-rolled-back'
    })
  })

  it('queues one more refresh when another arrives while a refresh is in flight', async () => {
    const store = await refreshed({ runtimeId: 'runtime-old', appVersion: '1.2.0' })

    nextHost = { runtimeId: 'runtime-old', appVersion: '1.2.0' }
    const first = store.getState().refreshRemoteServerUpdates()
    await flush()
    const readsAfterFirstStart = statusReads.length
    expect(store.getState().remoteServerUpdatesChecking).toBe(true)

    // The server finishes updating while the first refresh is still in flight; multiple calls coalesce.
    nextHost = { runtimeId: 'runtime-new', appVersion: APP_VERSION }
    const second = store.getState().refreshRemoteServerUpdates()
    const third = store.getState().refreshRemoteServerUpdates()
    await flush()
    expect(statusReads.length).toBe(readsAfterFirstStart)

    // Releasing the in-flight refresh runs the single queued follow-up pass.
    statusReads.at(-1)!.release()
    await flush()
    expect(statusReads.length).toBe(readsAfterFirstStart + 1)
    expect(store.getState().remoteServerUpdatesChecking).toBe(true)

    statusReads.at(-1)!.release()
    await Promise.all([first, second, third])

    expect(statusReads.length).toBe(readsAfterFirstStart + 1)
    expect(updaterCalls).toHaveLength(0)
    expect(store.getState().remoteServerUpdatesChecking).toBe(false)
    expect(entryOf(store)).toMatchObject({
      phase: 'current',
      currentVersion: APP_VERSION,
      runtimeId: 'runtime-new'
    })
    expect(rowLine(store)).toBe(`v${APP_VERSION}`)
  })
})
