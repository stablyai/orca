// A relayed request names a saved server by id. If that server is removed while the request is
// being prepared, nothing nested in it (tunnels, status probes) may prepare another saved server
// that is merely named like the removed one's id.
import '../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  addEnvironmentFromPairingCode,
  removeEnvironment
} from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { encodePairingOffer } from '../../../shared/remote-runtime/pairing/pairing'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  closeRemoteRuntimeRequestConnection,
  getRuntimeEnvironmentStatusSnapshot
} from '../../ipc/runtime-environments/connections/runtime-environment-request-connections'
import { activateRelayStatusOwner } from './orcad-relay-hosts'
import { createPairedServerRelayHosts } from '../../ipc/runtime-environments/mobile-relay/paired-server-relay-hosts'
import { prepareRecipeVm } from '../../ipc/runtime-environments/managed-orcad/runtime-environment-recipe-vm-wake'
import type * as RecipeVmWake from '../../ipc/runtime-environments/managed-orcad/runtime-environment-recipe-vm-wake'
import type * as ManagedTunnel from '../../managed-server/lifecycle/orcad-managed-tunnel'
import { isRecipeVmEnvironmentAsleep } from '../../ephemeral-vm/recipe-vm-asleep'
import type * as RecipeVmAsleep from '../../ephemeral-vm/recipe-vm-asleep'

const tunnelled = vi.hoisted((): string[] => [])

// Real implementations, observed: what each preparation step reached.
vi.mock(
  '../../ipc/runtime-environments/managed-orcad/runtime-environment-recipe-vm-wake',
  async (importOriginal) => {
    const actual = await importOriginal<typeof RecipeVmWake>()
    return { ...actual, prepareRecipeVm: vi.fn(actual.prepareRecipeVm) }
  }
)
vi.mock('../../managed-server/lifecycle/orcad-managed-tunnel', async (importOriginal) => {
  const actual = await importOriginal<typeof ManagedTunnel>()
  return {
    ...actual,
    ensureOrcadManagedTunnel: async (
      ...args: Parameters<typeof actual.ensureOrcadManagedTunnel>
    ) => {
      const environment = await actual.ensureOrcadManagedTunnel(...args)
      tunnelled.push(environment.id)
      return environment
    }
  }
})
vi.mock('../../ephemeral-vm/recipe-vm-asleep', async (importOriginal) => {
  const actual = await importOriginal<typeof RecipeVmAsleep>()
  return { ...actual, isRecipeVmEnvironmentAsleep: vi.fn(actual.isRecipeVmEnvironmentAsleep) }
})

const hubData = mkdtempSync(join(tmpdir(), 'orcad-relay-namesake-hub-'))
setAppEnvironment({
  getPath: () => hubData,
  getAppPath: () => hubData,
  getVersion: () => '0.0.0',
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
})

const pairingCode = (seed: number) =>
  encodePairingOffer({
    v: 2,
    endpoint: `ws://127.0.0.1:${41100 + seed}`,
    publicKeyB64: Buffer.alloc(32, seed).toString('base64'),
    deviceToken: `fake-token-${seed}`,
    pairedDeviceId: `fake-client-${seed}`
  })

describe('a relayed request whose server is removed while it is prepared', () => {
  const cleanups: (() => void)[] = []
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
      cleanup()
    }
    tunnelled.length = 0
    vi.mocked(prepareRecipeVm).mockClear()
  })

  async function savedWithNamesake(connectionDependency?: 'ssh-tunnel') {
    const registry = mkdtempSync(join(tmpdir(), 'orcad-relay-namesake-'))
    const saved = await addEnvironmentFromPairingCode(registry, {
      name: 'Build box',
      pairingCode: pairingCode(1),
      ...(connectionDependency ? { connectionDependency } : {})
    })
    const namesake = await addEnvironmentFromPairingCode(registry, {
      name: saved.id,
      pairingCode: pairingCode(2)
    })
    cleanups.push(
      () => closeRemoteRuntimeRequestConnection(saved.id),
      () => closeRemoteRuntimeRequestConnection(namesake.id)
    )
    const hosts = createPairedServerRelayHosts({
      userDataPath: registry,
      listRelayable: async () => [],
      findRelayable: async (id) =>
        id === saved.id ? { environment: saved, reach: null } : undefined
    })
    return { registry, saved, namesake, hosts }
  }

  const preparedIds = (): string[] =>
    vi
      .mocked(prepareRecipeVm)
      .mock.calls.map(([, environment]) => (environment as KnownRuntimeEnvironment).id)

  it('never prepares the tunnel of a server named like it', async () => {
    const { registry, saved, namesake, hosts } = await savedWithNamesake()
    const { prepareRecipeVm: real } = await vi.importActual<typeof RecipeVmWake>(
      '../../ipc/runtime-environments/managed-orcad/runtime-environment-recipe-vm-wake'
    )
    vi.mocked(prepareRecipeVm).mockImplementationOnce(async (...args) => {
      await removeEnvironment(registry, saved.id)
      return real(...args)
    })
    await hosts.resolve(saved.id).catch(() => null)
    expect(tunnelled).not.toContain(namesake.id)
    expect(preparedIds()).not.toContain(namesake.id)
  })

  it('never lets its status probe prepare a server named like it', async () => {
    const { registry, saved, namesake, hosts } = await savedWithNamesake('ssh-tunnel')
    vi.mocked(isRecipeVmEnvironmentAsleep).mockImplementationOnce(async () => {
      await removeEnvironment(registry, saved.id)
      return false
    })
    await hosts
      .call({ environmentId: saved.id }, 'status.get', undefined, { timeoutMs: 2_000 })
      .catch(() => null)
    expect(tunnelled).not.toContain(namesake.id)
    expect(preparedIds()).not.toContain(namesake.id)
  })

  it('never watches the status of a server named like a removed one', async () => {
    const { registry, saved, namesake } = await savedWithNamesake()
    await removeEnvironment(registry, saved.id)
    await activateRelayStatusOwner(registry, saved.id, () => true)
    expect(getRuntimeEnvironmentStatusSnapshot(namesake.id)).toBeNull()
  })
})
