import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { REMOTE_SERVER_UPDATE_CAPABILITY } from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { getRuntimeServerProblemLine } from '@/components/settings/runtime-environments/server-rows/runtime-server-row-meta'
import { getRuntimeServerVersionText } from '@/components/settings/runtime-environments/server-rows/runtime-server-row-presentation'
import { checkCoversRemoteServerInventory } from './remote-server-update-check-coverage'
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
const statusCalls: { selector?: string; expectedEnvironmentPairingRevision?: number }[] = []
const waitDelays: number[] = []
/** The updater's answer; by default it refuses, so an Update attempt fails. */
let updaterResult: unknown = null
let updaterResponder: ((call: UpdaterCall) => unknown) | null = null
/** Main's pairing revision when the test re-pairs behind the renderer's back; null accepts any. */
let mainPairing: number | null = null
let versionError: Error | null = null
const pairingChanged = {
  id: 'pinned',
  ok: false,
  error: { code: 'runtime_environment_changed', message: 'Runtime environment pairing changed' }
}
/** Whether main refuses a call pinned to another pairing revision. */
function refusedByMain(expected: number | undefined): boolean {
  return mainPairing !== null && expected !== undefined && expected !== mainPairing
}

beforeEach(() => {
  statusReads.length = 0
  statusCalls.length = 0
  waitDelays.length = 0
  listed = [SERVER]
  nextHost = { runtimeId: 'runtime-old', appVersion: '1.2.0' }
  listGate = null
  updaterGate = null
  updaterCalls.length = 0
  updaterResult = null
  updaterResponder = null
  mainPairing = null
  versionError = null
  vi.stubGlobal('window', {
    setTimeout: (callback: () => void, ms?: number) => {
      if (ms !== undefined) {
        waitDelays.push(ms)
      }
      return setTimeout(callback, 0)
    },
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    api: {
      runtimeEnvironments: {
        list: async () => {
          const answer = listed
          await listGate?.promise
          return answer
        },
        getStatus: (args: { selector?: string; expectedEnvironmentPairingRevision?: number }) => {
          statusCalls.push(args)
          return refusedByMain(args.expectedEnvironmentPairingRevision)
            ? Promise.resolve(pairingChanged)
            : answerStatus(nextHost)
        },
        call: async (call: UpdaterCall) => {
          updaterCalls.push(call)
          await updaterGate?.promise
          if (refusedByMain(call.expectedEnvironmentPairingRevision)) {
            return pairingChanged
          }
          const result = updaterResponder ? updaterResponder(call) : updaterResult
          return result === null
            ? {
                id: 'updater',
                ok: false,
                error: { code: 'remote_update_failed', message: 'Download failed' }
              }
            : { id: 'updater', ok: true, result }
        }
      },
      updater: {
        getVersion: async () => {
          if (versionError) {
            throw versionError
          }
          return APP_VERSION
        }
      }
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

  it('ends an update main refuses after a re-pair the renderer has not seen yet', async () => {
    const store = await refreshed(UPDATER_HOST)
    updaterResponder = (call) => {
      if (call.method === 'updater.check') {
        // Re-paired in main before the first poll; this renderer's catalog still holds pairing 1.
        mainPairing = 2
      }
      return { status: { state: 'checking' } }
    }
    await store.getState().startRemoteServerUpdates([ID])
    expect(updaterCalls.map((call) => call.method)).toEqual(['updater.check', 'updater.getStatus'])
    expect(updaterCalls.map((call) => call.expectedEnvironmentPairingRevision)).toEqual([
      SERVER.createdAt,
      SERVER.createdAt
    ])
    expect(phase(store)).toBe('failed')
    expect(store.getState().remoteServerUpdatesRunning).toBe(false)
  })

  it('starts no follow-up from a check whose result a newer check superseded', async () => {
    const store = await refreshed(UPDATER_HOST)
    const refresh = store.getState().refreshRemoteServerUpdates()
    await flush()
    const older = statusReads.at(-1)!
    const releaseOlder = older.release
    older.release = noop
    // The host answers as a new runtime: a newer re-check starts and is held.
    nextHost = { ...UPDATER_HOST, runtimeId: 'runtime-new' }
    publishHost(store, 'runtime-new')
    await flush()
    const newer = statusReads.length
    releaseOlder()
    await refresh
    await flush()
    expect(statusReads).toHaveLength(newer)
    await releaseAll()
    expect(store.getState().remoteServerUpdates.get(ID)?.runtimeId).toBe('runtime-new')
  })

  // A result buffered for the shared write and then discarded there never reached the entry, so
  // the check must not count the server: Start would act on the older offer still displayed.
  it('counts a server as checked only if its buffered result survives publication', async () => {
    const second = { ...SERVER, id: 'env-other', name: 'env-other' }
    listed = [SERVER, second]
    const store = await refreshed(UPDATER_HOST)
    const displayed = store.getState().remoteServerUpdates.get(ID)
    expect(displayed).toMatchObject({ phase: 'available', runtimeId: 'runtime-old' })
    statusCalls.length = 0
    statusReads.length = 0
    const release = (selector: string): void => {
      const index = statusCalls.findIndex((call) => call.selector === selector)
      const read = statusReads[index]
      const { release: answer } = read
      read.release = noop
      answer()
    }

    const refresh = store.getState().refreshRemoteServerUpdates()
    await flush()
    // This server's result is in, buffered behind the other server's held read.
    release(ID)
    await flush()
    // The host restarts first; the re-check that triggers takes the entry from this refresh.
    nextHost = { ...UPDATER_HOST, runtimeId: 'runtime-new' }
    publishHost(store, 'runtime-new')
    await flush()
    release(second.id)
    const check = (await refresh)!

    expect(check.checkedEnvironmentIds).toEqual([second.id])
    expect(store.getState().remoteServerUpdates.get(ID)).toBe(displayed)
    updaterCalls.length = 0
    await store.getState().startRemoteServerUpdates([ID], check)
    expect(updaterCalls).toEqual([])
    expect(phase(store)).toBe('available')
    await releaseAll()
  })

  it('still counts a valid observation that leaves the entry unchanged', async () => {
    const store = await refreshed(UPDATER_HOST)
    const update = store.getState().startRemoteServerUpdates([ID])
    await flush()
    await releaseAll()
    await update
    const failed = store.getState().remoteServerUpdates.get(ID)
    expect(failed?.phase).toBe('failed')

    // Lost contact keeps the failure as it is: nothing to write, but the server was observed.
    nextHost = new Error('temporarily unreachable')
    const refresh = store
      .getState()
      .refreshRemoteServerUpdates(undefined, { preserveFailureDetails: true })
    await flush()
    await releaseAll()
    const check = await refresh

    expect(store.getState().remoteServerUpdates.get(ID)).toBe(failed)
    expect(check?.checkedEnvironmentIds).toEqual([ID])
  })

  it('owns a server re-paired while its list was in flight, even after a finished update', async () => {
    const store = await refreshed(UPDATER_HOST)
    listGate = gate()
    const refresh = store.getState().refreshRemoteServerUpdates({ includePrerelease: true })
    await flush()
    await store.getState().startRemoteServerUpdates([ID])
    store.getState().setRuntimeEnvironments([{ ...SERVER, pairingRevision: 2 }])
    listGate.open()
    await flush()
    await releaseAll()
    await refresh
    expect(updaterCalls.at(-1)?.params).toEqual({
      includePrerelease: true,
      includePerfPrerelease: false
    })
    expect(store.getState().remoteServerUpdates.get(ID)?.error).toBe('Download failed')
  })

  it('re-checks with the refresh options when the host changed runtime mid-check', async () => {
    const store = createTestStore()
    publishHost(store, 'runtime-old')
    nextHost = UPDATER_HOST
    const refresh = store.getState().refreshRemoteServerUpdates({ includePrerelease: true })
    await flush()
    // The host restarts while the fresh entry's check is out; that check keeps ownership.
    nextHost = { ...UPDATER_HOST, runtimeId: 'runtime-new' }
    publishHost(store, 'runtime-new')
    await flush()
    await releaseAll()
    await refresh
    await releaseAll()
    expect(updaterCalls.map((call) => call.params)).toEqual([
      { includePrerelease: true, includePerfPrerelease: false },
      { includePrerelease: true, includePerfPrerelease: false }
    ])
    expect(store.getState().remoteServerUpdates.get(ID)?.runtimeId).toBe('runtime-new')
  })

  it('settles a fresh entry when its check cannot read this app version', async () => {
    const store = await refreshed({ runtimeId: 'runtime-old', appVersion: '1.2.0' })
    versionError = new Error('version unavailable')
    store.getState().setRuntimeEnvironments([{ ...SERVER, pairingRevision: 2 }])
    expect(phase(store)).toBe('checking')
    await flush()
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'offline',
      error: 'version unavailable'
    })
  })

  it('rejects foreground refresh on getVersion failure, restores options, preserves lastCheckedAt, and removes only owned checking rows', async () => {
    const second = { ...SERVER, id: 'env-new', name: 'env-new' }
    const store = await refreshed(UPDATER_HOST)
    expect(phase(store)).toBe('available')
    const lastCheckedBefore = store.getState().remoteServerUpdatesLastCheckedAt
    listed = [SERVER, second]
    versionError = new Error('version unavailable')
    await expect(
      store.getState().refreshRemoteServerUpdates({
        includePrerelease: true,
        includePerfPrerelease: false
      })
    ).rejects.toThrow('version unavailable')
    expect(store.getState().remoteServerUpdateCheckOptions).toBeNull()
    expect(store.getState().remoteServerUpdatesLastCheckedAt).toBe(lastCheckedBefore)
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('available')
    expect(store.getState().remoteServerUpdates.has('env-new')).toBe(false)
    expect(store.getState().remoteServerUpdatesChecking).toBe(false)
  })

  it('keeps an explicit channel check pending when a concurrent update finishes before list() returns', async () => {
    const store = await refreshed(UPDATER_HOST)
    let releaseList!: () => void
    let listCalls = 0
    window.api.runtimeEnvironments.list = async () => {
      listCalls += 1
      if (listCalls === 1) {
        await new Promise<void>((resolve) => {
          releaseList = resolve
        })
      }
      return listed
    }
    let downloaded = false
    let installed = false
    updaterResponder = (call) => {
      // The update's own check offers the build it installs; once on it, the channel offers rc.1.
      if (call.method === 'updater.check') {
        return { status: { state: 'available', version: installed ? '1.4.0-rc.1' : APP_VERSION } }
      }
      if (call.method === 'updater.download') {
        downloaded = true
        return { status: { state: 'downloaded', version: APP_VERSION } }
      }
      if (call.method === 'updater.install') {
        installed = true
        nextHost = { ...UPDATER_HOST, runtimeId: 'runtime-new', appVersion: APP_VERSION }
        return { runtimeId: 'runtime-old', targetVersion: APP_VERSION }
      }
      return downloaded
        ? { status: { state: 'downloaded', version: APP_VERSION } }
        : { status: { state: 'available', version: APP_VERSION } }
    }

    const explicit = store
      .getState()
      .refreshRemoteServerUpdates({ includePrerelease: true, includePerfPrerelease: false })
    await flush()

    // Start AND complete an update batch while list() is still held.
    const batch = store.getState().startRemoteServerUpdates([ID])
    await flush()
    await releaseAll()
    await batch
    expect(store.getState().remoteServerUpdatesRunning).toBe(false)
    expect(store.getState().remoteServerUpdates.get(ID)?.phase).toBe('updated')

    // Now unblock list(): the fenced host is still deferred and checked on the explicit channel.
    updaterCalls.length = 0
    releaseList()
    await flush()
    await releaseAll()
    await explicit

    expect(updaterCalls.some((call) => call.method === 'updater.check')).toBe(true)
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'available',
      targetVersion: '1.4.0-rc.1',
      runtimeId: 'runtime-new'
    })
  })

  it('binds check coverage to pairing identity and avoids duplicate re-pair checks for covered hosts while keeping uncovered ones', async () => {
    const second = { ...SERVER, id: 'env-other', name: 'env-other' }
    listed = [SERVER, second]
    const store = await refreshed(UPDATER_HOST)
    const firstCheckPromise = store.getState().refreshRemoteServerUpdates()
    await flush()
    await releaseAll()
    const firstCheck = (await firstCheckPromise)!
    expect(
      checkCoversRemoteServerInventory(
        firstCheck,
        [...store.getState().remoteServerUpdates.values()],
        store.getState().runtimeEnvironments
      )
    ).toBe(true)

    // Re-pairing SERVER under the same ID invalidates the old check token.
    const repaired = { ...SERVER, pairingRevision: 2 }
    listed = [repaired, second]
    statusCalls.length = 0
    // A scoped refresh for second must still let reconcilePairings independently check repaired SERVER.
    const scoped = store
      .getState()
      .refreshRemoteServerUpdates(undefined, { environmentIds: [second.id] })
    await flush()
    await releaseAll()
    await scoped
    expect(
      checkCoversRemoteServerInventory(
        firstCheck,
        [...store.getState().remoteServerUpdates.values()],
        store.getState().runtimeEnvironments
      )
    ).toBe(false)
    expect(
      statusCalls.some(
        (call) => call.selector === SERVER.id && call.expectedEnvironmentPairingRevision === 2
      )
    ).toBe(true)

    // A full refresh seeing a new pairingRevision: 3 must check SERVER once (no superseded duplicate).
    listed = [{ ...SERVER, pairingRevision: 3 }, second]
    statusCalls.length = 0
    const full = store.getState().refreshRemoteServerUpdates()
    await flush()
    await releaseAll()
    await full
    expect(
      statusCalls.filter(
        (call) => call.selector === SERVER.id && call.expectedEnvironmentPairingRevision === 3
      )
    ).toHaveLength(1)
  })

  it('stops a restart poll immediately when main refuses a stale pairing revision', async () => {
    const store = await refreshed(UPDATER_HOST)
    let downloaded = false
    updaterResponder = (call) => {
      if (call.method === 'updater.download') {
        downloaded = true
        return { status: { state: 'downloaded', version: APP_VERSION } }
      }
      if (call.method === 'updater.install') {
        mainPairing = 2
        return { runtimeId: 'runtime-old', targetVersion: APP_VERSION }
      }
      return downloaded
        ? { status: { state: 'downloaded', version: APP_VERSION } }
        : { status: { state: 'available', version: APP_VERSION } }
    }
    waitDelays.length = 0
    await store.getState().startRemoteServerUpdates([ID])
    // Restart probe carried the pinned pairing and propagated refusal without sleeping to retry.
    expect(statusCalls.at(-1)?.expectedEnvironmentPairingRevision).toBe(SERVER.createdAt)
    expect(waitDelays).not.toContain(500)
    expect(phase(store)).toBe('failed')
    expect(store.getState().remoteServerUpdatesRunning).toBe(false)
  })

  it('stops a restart poll immediately when ownership is lost mid-probe', async () => {
    const store = await refreshed(UPDATER_HOST)
    let downloaded = false
    updaterResponder = (call) => {
      if (call.method === 'updater.download') {
        downloaded = true
        return { status: { state: 'downloaded', version: APP_VERSION } }
      }
      if (call.method === 'updater.install') {
        return { runtimeId: 'runtime-old', targetVersion: APP_VERSION }
      }
      return downloaded
        ? { status: { state: 'downloaded', version: APP_VERSION } }
        : { status: { state: 'available', version: APP_VERSION } }
    }
    waitDelays.length = 0
    const run = store.getState().startRemoteServerUpdates([ID])
    await flush()
    expect(phase(store)).toBe('restarting')
    // The restart probe is held; re-pairing revokes this update's ownership.
    const restartProbe = statusReads.at(-1)!
    const releaseRestartProbe = restartProbe.release
    restartProbe.release = noop
    store.getState().setRuntimeEnvironments([{ ...SERVER, pairingRevision: 2 }])
    await flush()
    const pollsBeforeRelease = statusCalls.length
    releaseRestartProbe()
    await run
    expect(waitDelays).not.toContain(500)
    expect(statusCalls).toHaveLength(pollsBeforeRelease)
    expect(store.getState().remoteServerUpdatesRunning).toBe(false)
    await releaseAll()
    expect(phase(store)).toBe('available')
  })

  it('queues one follow-up refresh when another arrives while checking', async () => {
    const store = await refreshed({ runtimeId: 'runtime-old', appVersion: '1.2.0' })
    const first = store.getState().refreshRemoteServerUpdates()
    await flush()
    const readsAfterFirst = statusReads.length

    nextHost = { runtimeId: 'runtime-new', appVersion: APP_VERSION }
    publishHost(store, null)
    const second = store.getState().refreshRemoteServerUpdates()
    const third = store.getState().refreshRemoteServerUpdates()
    await flush()
    expect(statusReads).toHaveLength(readsAfterFirst)

    statusReads.at(-1)!.release()
    await flush()
    expect(statusReads).toHaveLength(readsAfterFirst + 1)

    await releaseAll()
    await Promise.all([first, second, third])
    expect(statusReads).toHaveLength(readsAfterFirst + 1)
    expect(store.getState().remoteServerUpdates.get(ID)).toMatchObject({
      phase: 'current',
      currentVersion: APP_VERSION,
      runtimeId: 'runtime-new'
    })
  })
})
