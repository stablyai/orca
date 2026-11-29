import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { REMOTE_SERVER_UPDATE_CAPABILITY } from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { getRuntimeServerProblemLine } from '@/components/settings/runtime-environments/server-rows/runtime-server-row-meta'
import { getRuntimeServerVersionText } from '@/components/settings/runtime-environments/server-rows/runtime-server-row-presentation'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { withdrawnRemoteServerUpdateKey } from './remote-server-update-eligibility'

const ID = 'env-test'
const noop = (): void => {}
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

/** status.get answers, released by the test so their order is explicit. */
const statusReads: { host: Host | Error; release: () => void }[] = []
let listed: PublicKnownRuntimeEnvironment[] = [SERVER]

function answerStatus(host: Host | Error): Promise<unknown> {
  return new Promise((resolve, reject) => {
    statusReads.push({
      host,
      release: () =>
        host instanceof Error
          ? reject(host)
          : resolve({ id: 'status', ok: true, result: runtimeStatus(host) })
    })
  })
}

/** The next status.get answer; held until released. */
let nextHost: Host | Error = { runtimeId: 'runtime-old', appVersion: '1.2.0' }

type Gate = { promise: Promise<void>; open: () => void }
function gate(): Gate {
  let open = noop
  const promise = new Promise<void>((resolve) => {
    open = resolve
  })
  return { promise, open }
}
/** While set, list and updater answers wait for the test to open them. */
let listGate: Gate | null = null
let updaterGate: Gate | null = null
type UpdaterCall = { method: string; params?: unknown; expectedEnvironmentPairingRevision?: number }
const updaterCalls: UpdaterCall[] = []
/** The updater's answer; by default it refuses, so an Update attempt fails. */
let updaterResult: unknown = null

beforeEach(() => {
  statusReads.length = 0
  listed = [SERVER]
  nextHost = { runtimeId: 'runtime-old', appVersion: '1.2.0' }
  listGate = null
  updaterGate = null
  updaterCalls.length = 0
  updaterResult = null
  vi.stubGlobal('window', {
    setTimeout: (callback: () => void) => setTimeout(callback, 0),
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    api: {
      runtimeEnvironments: {
        list: async () => {
          const answer = listed
          await listGate?.promise
          return answer
        },
        getStatus: () => answerStatus(nextHost),
        call: async (call: UpdaterCall) => {
          updaterCalls.push(call)
          await updaterGate?.promise
          return updaterResult === null
            ? {
                id: 'updater',
                ok: false,
                error: { code: 'remote_update_failed', message: 'Download failed' }
              }
            : { id: 'updater', ok: true, result: updaterResult }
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

async function releaseAll(): Promise<void> {
  while (statusReads.some((read) => read.release !== noop)) {
    for (const read of statusReads) {
      const { release } = read
      read.release = noop
      release()
    }
    await flush()
  }
}

function hostAnswers(runtimeId: string | null): RuntimeEnvironmentStatus {
  return {
    status:
      runtimeId === null ? null : runtimeStatus({ runtimeId, appVersion: 'reported-elsewhere' }),
    checkedAt: 1
  }
}

function publishHost(store: ReturnType<typeof createTestStore>, runtimeId: string | null): void {
  store.setState({ runtimeStatusByEnvironmentId: new Map([[ID, hostAnswers(runtimeId)]]) })
}

/** What the settings row shows for this server, read from the shared entry. */
function rowLine(store: ReturnType<typeof createTestStore>): string | null {
  const remoteUpdate = store.getState().remoteServerUpdates.get(ID)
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

async function refreshed(host: Host): Promise<ReturnType<typeof createTestStore>> {
  const store = createTestStore()
  publishHost(store, host.runtimeId)
  nextHost = host
  const refresh = store.getState().refreshRemoteServerUpdates()
  await flush()
  await releaseAll()
  await refresh
  return store
}

describe('remote server update entries follow the host', () => {
  it('returns every surface to the version once the host comes back updated', async () => {
    const store = await refreshed({ runtimeId: 'runtime-old', appVersion: '1.2.0' })
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('manual')
    expect(rowLine(store)).toBe('Update Orca on the server host')

    nextHost = { runtimeId: 'runtime-new', appVersion: APP_VERSION }
    publishHost(store, 'runtime-new')
    await flush()
    await releaseAll()

    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'current',
      currentVersion: APP_VERSION,
      runtimeId: 'runtime-new'
    })
    expect(rowLine(store)).toBe(`v${APP_VERSION}`)
    // A second consumer of the same entry: Update all has nothing left to start.
    await store.getState().startRemoteServerUpdates()
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('current')
    expect(store.getState().remoteServerUpdatesRunning).toBe(false)
  })

  it('keeps a newer failure when an older check answers after it', async () => {
    const updater = { updater: true, appVersion: '1.2.0' }
    const store = await refreshed({ runtimeId: 'runtime-old', ...updater })
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('available')

    // A re-check samples the host as at-target, but its answer is held.
    nextHost = { runtimeId: 'runtime-new', ...updater, appVersion: APP_VERSION }
    publishHost(store, 'runtime-new')
    await flush()
    const heldCheck = statusReads.at(-1)
    expect(heldCheck).toBeDefined()

    // The Update runs and fails meanwhile.
    const held = heldCheck!.release
    heldCheck!.release = noop
    await store.getState().startRemoteServerUpdates([ID])
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('failed')
    expect(rowLine(store)).toBe('Update failed')

    held()
    await flush()
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('failed')
    expect(rowLine(store)).toBe('Update failed')
  })

  it('drops a check that began before the server was removed and added again', async () => {
    const store = await refreshed({ runtimeId: 'runtime-old', appVersion: '1.2.0' })
    nextHost = { runtimeId: 'runtime-new', appVersion: APP_VERSION }
    publishHost(store, 'runtime-new')
    await flush()
    const stale = statusReads.at(-1)!
    const staleRelease = stale.release
    stale.release = noop

    // Removed: the next refresh lists nothing.
    listed = []
    await store.getState().refreshRemoteServerUpdates()
    staleRelease()
    await flush()
    expect(store.getState().remoteServerUpdates.has(ID)).toBe(false)

    // Added again: its own check decides, not the one held from before.
    listed = [SERVER]
    nextHost = { runtimeId: 'runtime-new', appVersion: '1.2.5' }
    const refresh = store.getState().refreshRemoteServerUpdates()
    await flush()
    await releaseAll()
    await refresh
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'manual',
      currentVersion: '1.2.5'
    })
  })

  it('treats lost contact as no evidence and checks again when contact returns', async () => {
    const store = await refreshed({ runtimeId: 'runtime-old', appVersion: '1.2.0' })
    const reads = statusReads.length

    publishHost(store, null)
    await flush()
    expect(statusReads).toHaveLength(reads)

    // The host answers, but the check can't reach it: the entry stays as it was.
    nextHost = new Error('connection lost')
    publishHost(store, 'runtime-new')
    await flush()
    await releaseAll()
    expect(statusReads).toHaveLength(reads + 1)
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('manual')

    // Same host status again is not a contact change.
    publishHost(store, 'runtime-new')
    await flush()
    expect(statusReads).toHaveLength(reads + 1)

    publishHost(store, null)
    nextHost = { runtimeId: 'runtime-new', appVersion: APP_VERSION }
    publishHost(store, 'runtime-new')
    await flush()
    await releaseAll()
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('current')
  })

  it('re-derives an updated entry from the host once it runs as another runtime', async () => {
    const store = await refreshed({ runtimeId: 'runtime-old', appVersion: APP_VERSION })
    store.setState({
      remoteServerUpdates: new Map([
        [
          ID,
          {
            ...store.getState().remoteServerUpdates.get(ID)!,
            phase: 'updated',
            runtimeId: 'runtime-updated'
          }
        ]
      ])
    })
    // The update's own runtime: nothing to re-check.
    publishHost(store, 'runtime-updated')
    await flush()
    const reads = statusReads.length
    // Rolled back by hand on the host.
    nextHost = { runtimeId: 'runtime-rolled-back', appVersion: '1.2.0' }
    publishHost(store, 'runtime-rolled-back')
    await flush()
    await releaseAll()
    expect(statusReads).toHaveLength(reads + 1)
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'manual',
      currentVersion: '1.2.0'
    })
  })
})

const UPDATER_HOST = { runtimeId: 'runtime-old', updater: true, appVersion: '1.2.0' }

function phase(store: ReturnType<typeof createTestStore>): string | undefined {
  return store.getState().remoteServerUpdates.get(ID)?.phase
}

/** The host refused this pairing (revoked or replaced): explicit, unlike lost contact. */
function publishRefused(
  store: ReturnType<typeof createTestStore>,
  blockedReason: 'access-revoked' | 'server-replaced'
): void {
  const snapshot = {
    environmentId: ID,
    pairingRevision: 1,
    sequence: 2,
    checkedAt: 2,
    status: null,
    verification: 'blocked' as const,
    blockedReason,
    transport: 'disconnected' as const
  }
  store.setState({
    runtimeStatusByEnvironmentId: new Map([[ID, { snapshot, status: null, checkedAt: 2 }]])
  })
}

describe('remote server update writes stay ordered', () => {
  it('keeps a failure written while a refresh was still listing servers', async () => {
    const store = await refreshed(UPDATER_HOST)
    expect(phase(store)).toBe('available')

    listGate = gate()
    const refresh = store.getState().refreshRemoteServerUpdates()
    await flush()
    await store.getState().startRemoteServerUpdates([ID])
    expect(phase(store)).toBe('failed')
    const reads = statusReads.length

    listGate.open()
    await flush()
    await releaseAll()
    await refresh
    // The refresh began before the failure, so it neither re-checks nor replaces it.
    expect(statusReads).toHaveLength(reads)
    expect(phase(store)).toBe('failed')
  })

  it('ends an update begun before the server was re-paired under its ID', async () => {
    const store = await refreshed(UPDATER_HOST)
    // The host keeps checking, so the update would poll its updater until its deadline.
    updaterResult = { status: { state: 'checking' } }
    updaterGate = gate()
    const run = store.getState().startRemoteServerUpdates([ID])
    await flush()
    expect(phase(store)).toBe('checking-update')
    // Main refuses these calls once the pairing they were approved for is gone.
    expect(updaterCalls.map((call) => call.expectedEnvironmentPairingRevision)).toEqual([
      SERVER.createdAt
    ])

    // Re-paired: same ID, new pairing. Its entry starts over and is checked again.
    store.getState().setRuntimeEnvironments([{ ...SERVER, pairingRevision: 2 }])
    expect(phase(store)).toBe('checking')

    // The old update stops at its next step instead of polling the new server.
    updaterGate.open()
    await run
    expect(updaterCalls).toHaveLength(1)
    expect(phase(store)).toBe('checking')

    await releaseAll()
    expect(phase(store)).toBe('available')
  })

  it('does not re-create a removed and re-added server from an update that settles later', async () => {
    const store = await refreshed(UPDATER_HOST)
    updaterGate = gate()
    const run = store.getState().startRemoteServerUpdates([ID])
    await flush()

    store.getState().setRuntimeEnvironments([])
    expect(store.getState().remoteServerUpdates.has(ID)).toBe(false)
    const readded = { ...SERVER, createdAt: 3, updatedAt: 3 }
    listed = [readded]
    store.getState().setRuntimeEnvironments(listed)

    updaterGate.open()
    await run
    expect(store.getState().remoteServerUpdates.has(ID)).toBe(false)

    const refresh = store.getState().refreshRemoteServerUpdates()
    await flush()
    await releaseAll()
    await refresh
    expect(phase(store)).toBe('available')
  })

  it('withdraws Update and Retry once revoked, but not on lost contact', async () => {
    const store = await refreshed(UPDATER_HOST)
    const withdrawn = (): string =>
      withdrawnRemoteServerUpdateKey(
        store.getState().remoteServerUpdates,
        store.getState().runtimeStatusByEnvironmentId
      )

    // Lost contact proves nothing: the entry stays actionable.
    publishHost(store, null)
    expect(withdrawn()).toBe('')

    // Revoked mid-update: the failure that follows is recorded, but Retry is withdrawn.
    updaterGate = gate()
    const run = store.getState().startRemoteServerUpdates([ID])
    await flush()
    publishRefused(store, 'access-revoked')
    updaterGate.open()
    await run
    expect(phase(store)).toBe('failed')
    expect(withdrawn()).toBe(`${ID}\n`)

    const calls = vi.fn()
    store.subscribe(calls)
    await store.getState().startRemoteServerUpdates([ID])
    expect(calls).not.toHaveBeenCalled()

    publishRefused(store, 'server-replaced')
    expect(withdrawn()).toBe(`${ID}\n`)
    await store.getState().startRemoteServerUpdates()
    expect(phase(store)).toBe('failed')
    expect(store.getState().remoteServerUpdatesRunning).toBe(false)
  })

  it('puts a queued update back without starting it once its server is revoked', async () => {
    const second = { ...SERVER, id: 'env-b', name: 'env-b' }
    const third = { ...SERVER, id: 'env-c', name: 'env-c' }
    listed = [SERVER, second, third]
    const store = await refreshed(UPDATER_HOST)
    updaterGate = gate()
    // Two run at once; the third waits in the queue.
    const run = store.getState().startRemoteServerUpdates([ID, 'env-b', 'env-c'])
    await flush()
    expect(store.getState().remoteServerUpdates.get('env-c')?.phase).toBe('queued')
    const snapshot = {
      environmentId: 'env-c',
      pairingRevision: 1,
      sequence: 2,
      checkedAt: 2,
      status: null,
      verification: 'blocked' as const,
      blockedReason: 'access-revoked' as const,
      transport: 'disconnected' as const
    }
    store.setState({
      runtimeStatusByEnvironmentId: new Map([['env-c', { snapshot, status: null, checkedAt: 2 }]])
    })
    updaterGate.open()
    await run
    expect(store.getState().remoteServerUpdates.get('env-c')?.phase).toBe('available')
    expect(phase(store)).toBe('failed')
  })

  it('settles a re-paired server it finds, with its own options, before it returns', async () => {
    const store = await refreshed(UPDATER_HOST)
    listed = [{ ...SERVER, pairingRevision: 2 }]
    const refresh = store.getState().refreshRemoteServerUpdates({ includePrerelease: true })
    await flush()
    await releaseAll()
    await refresh
    // Checked with the refresh's options (the updater refuses the check), not a plain re-check.
    expect(updaterCalls.map((call) => call.method)).toEqual(['updater.check'])
    expect(phase(store)).toBe('failed')
    await releaseAll()
    expect(phase(store)).toBe('failed')
  })

  it('never leaves a re-paired entry checking when contact is lost', async () => {
    const store = await refreshed({ runtimeId: 'runtime-old', appVersion: '1.2.0' })
    nextHost = new Error('connection lost')
    store.getState().setRuntimeEnvironments([{ ...SERVER, pairingRevision: 2 }])
    expect(phase(store)).toBe('checking')
    await flush()
    const reads = statusReads.length
    // The new pairing answers while its first check is out: that check still owns the entry.
    publishHost(store, 'runtime-new')
    await flush()
    expect(statusReads).toHaveLength(reads)
    await releaseAll()
    expect(phase(store)).toBe('offline')
  })

  it('keeps a removal or re-pair published while its list was in flight', async () => {
    const store = await refreshed({ runtimeId: 'runtime-old', appVersion: '1.2.0' })
    listGate = gate()
    const late = store.getState().refreshRemoteServerUpdates()
    await flush()
    store.getState().setRuntimeEnvironments([])
    listGate.open()
    await late
    expect(store.getState().runtimeEnvironments).toEqual([])
    expect(store.getState().removedRuntimeEnvironmentIds.has(ID)).toBe(true)
    expect(store.getState().remoteServerUpdates.has(ID)).toBe(false)

    store.getState().setRuntimeEnvironments([{ ...SERVER, pairingRevision: 2 }])
    listGate = gate()
    listed = [SERVER]
    const stale = store.getState().refreshRemoteServerUpdates()
    await flush()
    store.getState().setRuntimeEnvironments([{ ...SERVER, pairingRevision: 3 }])
    listGate.open()
    await flush()
    await releaseAll()
    await stale
    expect(store.getState().runtimeEnvironments.map((env) => env.pairingRevision)).toEqual([3])
  })
})
