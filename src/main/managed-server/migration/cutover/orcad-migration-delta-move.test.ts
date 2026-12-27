import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { addManagedOrcadEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-managed-orcad-store'
import { encodePairingOffer } from '../../../../shared/remote-runtime/pairing/pairing'
import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../persistence/persistence-test-harness'
import { Store } from '../../../persistence/loading-store/store'
import { retainOrcadMigrationSource } from '../../../persistence/migrating-orcad-catalog/retained-source/orcad-migration-source-retention'
import { fenceOrcadMigrationSource } from '../../../ssh/migration-source/orcad-migration-source-fence'
import type { SshConnectionManager } from '../../../ssh/connection/ssh-connection-manager'
import type { SshConnectionStore } from '../../../ssh/targets/ssh-connection-store'
import { setSshTargetRegistryStore } from '../../../ssh/targets/ssh-target-registry'
import { setConnectionManager } from '../../../ssh/application/ssh-application-context'
import { getPublicSshState } from '../../../ssh/application/ssh-renderer-broadcast'
import { SshTargetOrcadClaims } from '../../../ssh/targets/ssh-target-orcad-claims'
import { commitOrcadMigrationDestination } from './orcad-migration-cutover-coordinator'
import { runOrcadDeltaMove } from './orcad-migration-delta-move'
import { fakeOrcadMigrationDestination } from './testing/orcad-migration-destination-fake'

// The store's worker runs only in a built app.
vi.mock(
  '../../../../shared/remote-runtime/host-store/runtime-environment-managed-orcad-store',
  () =>
    import('../../../../shared/remote-runtime/host-store/runtime-environment-managed-orcad-operations')
)

const TARGET: SshTarget = {
  id: 'ssh-prod',
  label: 'Production',
  host: 'prod.example.com',
  port: 22,
  username: 'deploy',
  generation: 2
}
const ENV = '6f1f2a52-2d0a-4a55-9d0e-1f5f6f0e8a11'

const directories: string[] = []
afterEach(async () => {
  setConnectionManager(null)
  setSshTargetRegistryStore(null)
  await closeTestStores()
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const repoAt = (id: string, path: string) => ({
  id,
  path,
  displayName: id,
  badgeColor: '#737373',
  addedAt: 1,
  kind: 'git' as const,
  connectionId: TARGET.id
})

it('names the folder the server already has when it refuses the new projects, which stay shown', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orcad-delta-move-'))
  directories.push(userDataPath)
  const environment = await addManagedOrcadEnvironment(userDataPath, {
    id: ENV,
    name: 'Managed',
    pairingCode: encodePairingOffer({
      v: 2,
      endpoint: 'ws://127.0.0.1:41000',
      deviceToken: 'token',
      publicKeyB64: Buffer.alloc(32, 1).toString('base64')
    }),
    orcadDeployment: {
      sshTargetId: TARGET.id,
      sshTargetGeneration: 2,
      localPort: 41000,
      remotePort: 6768
    }
  })
  const store = createSqliteTestStore(Store, { dataFile: join(userDataPath, 'orca-data.json') })
  store.parts.sshTargets.addSshTarget(TARGET)
  store.addRepo(repoAt('moved', '/srv/moved'))
  const claims = new SshTargetOrcadClaims(store)
  const destination = fakeOrcadMigrationDestination()
  const fenced = await fenceOrcadMigrationSource({
    userDataPath,
    store,
    claims,
    targetId: TARGET.id,
    destinationEnvironmentId: ENV,
    destinationName: 'Managed',
    terminalProof: { verdict: 'exited', provenPtyIds: [] }
  })
  if (fenced.outcome !== 'fenced') {
    throw new Error('expected a fence')
  }
  const { migrationId } = fenced.cutover
  await commitOrcadMigrationDestination({ userDataPath, store, claims, destination }, migrationId)
  await retainOrcadMigrationSource(userDataPath, migrationId, store)

  store.addRepo(repoAt('new', '/srv/new'))
  const changed = { environmentId: ENV, sourceChangedAt: '2026-12-25T00:00:00.000Z' }
  store.parts.sshTargets.updateSshTarget(TARGET.id, { orcadFence: changed })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the state reads only the target.
  setSshTargetRegistryStore({
    getTarget: (id: string) => store.getSshTarget(id)
  } as unknown as SshConnectionStore)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only getState is read.
  setConnectionManager({
    getState: () => ({ targetId: TARGET.id, status: 'connected', error: null, reconnectAttempt: 0 })
  } as unknown as SshConnectionManager)
  destination.stage.mockRejectedValue(
    new Error('orcad_migration_stage_failed:orcad_migration_repository_path_conflict:/srv/new')
  )

  await expect(
    runOrcadDeltaMove({
      userDataPath,
      store,
      claims,
      target: store.getSshTarget(TARGET.id)!,
      environment,
      connectDestination: async () => {
        // Starting the server sends the window a status in the middle of the move.
        expect(getPublicSshState(TARGET.id)?.unmovedProjectsServerId).toBe(ENV)
        return destination
      },
      censusHost: async () => ({ verdict: 'exited', count: 0 }),
      runTargetLifecycle: (_id, operation) => operation()
    })
  ).resolves.toMatchObject({ outcome: 'refused', conflictPath: '/srv/new' })
  // The host still offers the move or keeping the server's version.
  expect(store.getSshTarget(TARGET.id)?.orcadFence).toEqual(changed)
})
