import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  insertJoinedWorker,
  isInstallationRetired,
  resumeJoinedWorker
} from '../worker-join/joined-worker-store'
import { hashSecret } from '../worker-join/worker-join-secrets'
import { removedHostName } from '../db/fleet/fleet-event-store'
import { removeFleetHost } from './fleet-host-removal'

const paired = vi.hoisted(() => ({ ids: new Set<string>() }))

vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => '/tmp/orca-test-user-data' })
}))
vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: async () =>
    [...paired.ids].map((id) => ({ id, name: 'pod-1-ab12', endpoints: [] })),
  removeEnvironment: async (_root: string, id: string) => {
    paired.ids.delete(id)
  }
}))
vi.mock('./credential-gateway/credential-gateway-runtime', () => ({
  revokeGatewayLaunchesOfEnvironment: () => 0
}))

const ENV = 'env-pod-1'
const CREDENTIAL = 'c'.repeat(43)

let db: OrchestrationDb
afterEach(() => db.close())

function fakeRuntime(lease: { state: string }): OrcaRuntimeService {
  const runtime = {
    parts: {
      host: { getRuntimeId: () => 'runtime-1' },
      orchestration: {
        getOrchestrationDb: () => db,
        resolveOrchestrationWorkerServer: async (selector: string) => {
          if (!paired.ids.has(ENV) || (selector !== ENV && selector !== 'pod-1-ab12')) {
            throw new Error('unknown server')
          }
          return { environmentId: ENV, name: 'pod-1-ab12', peerFingerprint: 'fp' }
        },
        getFederationLeases: () => ({
          list: () => ({ servers: [{ environmentId: ENV, state: lease.state }] }),
          forgetServer: () => undefined
        })
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: removal uses only these runtime members.
  return runtime as unknown as OrcaRuntimeService
}

describe('removing a fleet host', () => {
  it('refuses a live host and a forced CLI removal; a gone joined worker never resumes or joins again', async () => {
    db = new OrchestrationDb(':memory:')
    paired.ids = new Set([ENV])
    insertJoinedWorker(db, {
      environmentId: ENV,
      tunnelId: 'tunnel-1',
      name: 'pod-1',
      installationId: 'install-1',
      machineKey: 'machine-1',
      pool: null,
      linkId: 'link-1',
      credentialHash: hashSecret(CREDENTIAL)
    })
    const lease = { state: 'live' }
    const runtime = fakeRuntime(lease)
    const cli = { caller: { kind: 'local-cli' as const } }

    await expect(removeFleetHost(runtime, { host: ENV }, cli)).rejects.toMatchObject({
      code: 'host_live'
    })
    // An away host may be a laptop asleep: the CLI, which proves no person, may not remove it.
    lease.state = 'away'
    await expect(removeFleetHost(runtime, { host: ENV }, cli)).rejects.toMatchObject({
      code: 'forbidden'
    })
    lease.state = 'lost'
    // The CLI proves no person, whatever its environment says: it never stops workers to remove a host.
    await expect(removeFleetHost(runtime, { host: ENV, force: true }, cli)).rejects.toMatchObject({
      code: 'forbidden'
    })
    expect(resumeJoinedWorker(db, ENV, CREDENTIAL)).not.toBeNull()

    await expect(removeFleetHost(runtime, { host: 'pod-1-ab12' }, cli)).resolves.toEqual({
      environmentId: ENV,
      name: 'pod-1-ab12',
      removed: true,
      fencedWorkers: 0
    })
    expect(resumeJoinedWorker(db, ENV, CREDENTIAL)).toBeNull()
    expect(isInstallationRetired(db, 'install-1')).toBe(true)
    expect(paired.ids.has(ENV)).toBe(false)
    expect(removedHostName(db, ENV)).toBe('pod-1-ab12')
  })
})
