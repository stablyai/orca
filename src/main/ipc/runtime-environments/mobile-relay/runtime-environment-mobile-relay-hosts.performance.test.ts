// @orca-isolated-worker -- replaces node:fs statSync and closes process-wide environment store owner.
// STA-25510 (regression from #62238): cold windowless phone project-sections activation against real
// runtime-environment mobile-relay hosts must not run synchronous statSync inline when registering
// the registry watch, must not perform N full listEnvironments() registry clones across A paired
// servers when opening watches, and must keep concurrent watch setup within the 4-worker queue.
import type * as Fs from 'node:fs'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as EnvironmentStore from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import type * as SshTargetRegistry from '../../../ssh/targets/ssh-target-registry'
import type { RuntimeHostStatusSnapshot } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import { encodePairingOffer } from '../../../../shared/remote-runtime/pairing/pairing'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../shared/remote-runtime/protocol/protocol-version'
import { runEnvironmentStoreBatch } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-batch'
import { clearEnvironmentListCache } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-list-cache'
import { environmentStoreWriteCount } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-write-generation'
import { closeEnvironmentStore } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-worker-client'
import type { EnvironmentStoreRequest } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-worker-protocol'
import { createProjectGroup } from '../../../../shared/project/groups/project-groups'
import { MobileRelayServerProjectCatalogs } from '../../../runtime/mobile-desktop-relay/mobile-relay-server-project-catalogs'

const hoisted = vi.hoisted(
  (): {
    userDataPath: string
    inStoreWorker: boolean
    mainThreadStatSyncCalls: number
    listEnvironmentsCalls: number
    resolveEnvironmentCalls: number
    completedCatalogRpcs: number
    expectedCatalogRpcs: number
    allCatalogRpcsDone: PromiseWithResolvers<void> | null
    statusSnapshots: RuntimeHostStatusSnapshot[]
  } => ({
    userDataPath: '',
    inStoreWorker: false,
    mainThreadStatSyncCalls: 0,
    listEnvironmentsCalls: 0,
    resolveEnvironmentCalls: 0,
    completedCatalogRpcs: 0,
    expectedCatalogRpcs: 0,
    allCatalogRpcsDone: null,
    statusSnapshots: []
  })
)

class FakeEnvironmentStoreWorker extends EventEmitter {
  private readonly baseWrites = environmentStoreWriteCount()

  postMessage(request: EnvironmentStoreRequest): void {
    queueMicrotask(() => {
      hoisted.inStoreWorker = true
      let response: ReturnType<typeof runEnvironmentStoreBatch>
      try {
        response = structuredClone(runEnvironmentStoreBatch(request))
      } finally {
        hoisted.inStoreWorker = false
      }
      response.writes -= this.baseWrites
      this.emit('message', response)
    })
  }
  ref(): void {}
  unref(): void {}
  terminate(): Promise<number> {
    return Promise.resolve(0)
  }
}

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>()
  const trackedStatSync: typeof actual.statSync = Object.assign(
    (...args: Parameters<typeof actual.statSync>) => {
      if (
        !hoisted.inStoreWorker &&
        hoisted.userDataPath &&
        typeof args[0] === 'string' &&
        args[0].startsWith(hoisted.userDataPath)
      ) {
        hoisted.mainThreadStatSyncCalls += 1
      }
      return Reflect.apply(actual.statSync, actual, args)
    },
    actual.statSync
  )
  return {
    ...actual,
    statSync: trackedStatSync
  }
})

vi.mock('../../../worker-threads/worker-thread-spawn', () => ({
  spawnWorkerThread: () => new FakeEnvironmentStoreWorker()
}))

vi.mock(
  '../../../../shared/remote-runtime/host-store/runtime-environment-store',
  async (importOriginal) => {
    const actual = await importOriginal<typeof EnvironmentStore>()
    return {
      ...actual,
      listEnvironments: async (...args: Parameters<typeof actual.listEnvironments>) => {
        hoisted.listEnvironmentsCalls += 1
        return await actual.listEnvironments(...args)
      },
      resolveEnvironment: async (...args: Parameters<typeof actual.resolveEnvironment>) => {
        hoisted.resolveEnvironmentCalls += 1
        return await actual.resolveEnvironment(...args)
      }
    }
  }
)

vi.mock('../catalog/runtime-environment-registry-root', () => ({
  getRuntimeEnvironmentRegistryRoot: () => hoisted.userDataPath
}))

vi.mock('../connections/runtime-environment-request-connections', () => ({
  getRuntimeEnvironmentStatusSnapshots: () => hoisted.statusSnapshots
}))

vi.mock('../requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: async (_userDataPath: string, environmentId: string, method: string) => {
    const group = {
      ...createProjectGroup({
        name: `Group ${environmentId}`,
        createdFrom: 'manual',
        tabOrder: 0,
        now: 1
      }),
      id: `group-${environmentId}`
    }
    const result =
      method === 'repo.list'
        ? {
            repos: [
              {
                id: `repo-${environmentId}`,
                path: `/srv/${environmentId}`,
                displayName: environmentId,
                badgeColor: '#fff',
                addedAt: 1,
                projectGroupId: group.id
              }
            ]
          }
        : method === 'projectGroup.list'
          ? { groups: [group] }
          : { projects: [], setups: [] }
    const response = {
      id: method,
      ok: true as const,
      _meta: { runtimeId: `rt-${environmentId}` },
      result
    }
    hoisted.completedCatalogRpcs += 1
    if (
      hoisted.expectedCatalogRpcs > 0 &&
      hoisted.completedCatalogRpcs >= hoisted.expectedCatalogRpcs
    ) {
      hoisted.allCatalogRpcsDone?.resolve()
    }
    return response
  },
  subscribeRuntimeEnvironment: async (
    _userDataPath: string,
    environmentId: string,
    _method: string,
    _params: unknown,
    _timeoutMs: number | undefined,
    callbacks: {
      onEvent: (payload: { type: 'response'; response: unknown }) => void
      onClose: () => void
    }
  ) => {
    queueMicrotask(() => {
      callbacks.onEvent({
        type: 'response',
        response: {
          id: 'sub',
          ok: true,
          _meta: { runtimeId: `rt-${environmentId}` },
          result: { type: 'ready' }
        }
      })
    })
    return { close: () => {} }
  }
}))

vi.mock('../../../ssh/targets/ssh-target-registry', async (importOriginal) => {
  const actual = await importOriginal<typeof SshTargetRegistry>()
  return {
    ...actual,
    listRegisteredSshTargets: () => [],
    getRegisteredSshState: () => undefined
  }
})

vi.mock('../../../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsGateOpen: () => false
}))

vi.mock('../../../wsl/host-lifecycle/wsl-host-service-instance', () => ({
  getWslHostPhoneGate: () => undefined,
  getWslHostService: () => undefined,
  onWslHostStatusesChanged: () => () => {}
}))

vi.mock('../status/runtime-environment-status-owner', () => ({
  onRuntimeEnvironmentStatusPublished: () => () => {}
}))

import { addEnvironmentFromPairingCode } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { createRuntimeEnvironmentMobileRelayHosts } from './runtime-environment-mobile-relay-hosts'

function createPairingCode(seed: string): string {
  return encodePairingOffer({
    v: 2,
    endpoint: `wss://${seed}.example/runtime`,
    publicKeyB64: Buffer.alloc(32, seed).toString('base64'),
    deviceToken: `token-${seed}`
  })
}

describe('windowless cold activation registry I/O contract (STA-25510)', () => {
  const tempDirs: string[] = []

  beforeEach(() => {
    hoisted.inStoreWorker = false
    hoisted.mainThreadStatSyncCalls = 0
    hoisted.listEnvironmentsCalls = 0
    hoisted.resolveEnvironmentCalls = 0
    hoisted.completedCatalogRpcs = 0
    hoisted.expectedCatalogRpcs = 0
    hoisted.allCatalogRpcsDone = null
    hoisted.statusSnapshots = []
    clearEnvironmentListCache()
    hoisted.userDataPath = mkdtempSync(join(tmpdir(), 'orca-relay-cold-open-'))
    tempDirs.push(hoisted.userDataPath)
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
    })
    vi.setSystemTime(Date.now() + 100_000)
  })

  afterEach(async () => {
    vi.useRealTimers()
    clearEnvironmentListCache()
    hoisted.userDataPath = ''
    await removeTempDirs(tempDirs.splice(0))
  })

  afterAll(async () => {
    await closeEnvironmentStore()
  })

  it('uses 0 inline statSync calls and 1 listEnvironments call (point lookups per watch) on cold open across 10 paired servers', async () => {
    const serverCount = 10
    for (let i = 0; i < serverCount; i += 1) {
      const env = await addEnvironmentFromPairingCode(hoisted.userDataPath, {
        name: `Server-${i + 1}`,
        pairingCode: createPairingCode(`srv-${i + 1}`),
        runtimeId: `rt-seed-${i + 1}`
      })
      hoisted.statusSnapshots.push({
        environmentId: env.id,
        pairingRevision: env.pairingRevision ?? env.createdAt,
        sequence: 1,
        checkedAt: Date.now(),
        verification: 'verified',
        transport: 'ready',
        status: {
          runtimeId: `rt-seed-${i + 1}`,
          rendererGraphEpoch: 1,
          graphStatus: 'ready',
          authoritativeWindowId: null,
          liveTabCount: 0,
          liveLeafCount: 0,
          capabilities: ['mobile.delegatedDevices.v1'],
          runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
          minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION
        }
      })
    }

    // Advance past stamp settlement (>3 s) and reset counters so only the cold activation is measured.
    vi.setSystemTime(Date.now() + 10_000)
    hoisted.mainThreadStatSyncCalls = 0
    hoisted.listEnvironmentsCalls = 0
    hoisted.resolveEnvironmentCalls = 0

    const hosts = createRuntimeEnvironmentMobileRelayHosts()
    const catalogs = new MobileRelayServerProjectCatalogs(
      hosts,
      () => new Map(),
      () => Date.now()
    )

    // Cold read activates the registry watch, lists environments once, and warms all 10 servers.
    hoisted.completedCatalogRpcs = 0
    // Each server's catalog fetch issues 4 RPCs (repo.list, projectGroup.list, project.list, projectHostSetup.list).
    hoisted.expectedCatalogRpcs = serverCount * 4
    const allCatalogRpcsDone = Promise.withResolvers<void>()
    hoisted.allCatalogRpcsDone = allCatalogRpcsDone
    let notifiedCount = 0
    await catalogs.read(() => {
      notifiedCount += 1
    })
    await allCatalogRpcsDone.promise
    await vi.advanceTimersByTimeAsync(60)
    const warmed = await catalogs.read()

    expect(warmed).toHaveLength(serverCount)
    expect(notifiedCount).toBe(1)
    expect({
      mainThreadStatSyncCalls: hoisted.mainThreadStatSyncCalls,
      listEnvironmentsCalls: hoisted.listEnvironmentsCalls,
      resolveEnvironmentCalls: hoisted.resolveEnvironmentCalls
    }).toEqual({
      mainThreadStatSyncCalls: 0,
      listEnvironmentsCalls: 1,
      resolveEnvironmentCalls: serverCount
    })

    catalogs.dispose()
  })
})
