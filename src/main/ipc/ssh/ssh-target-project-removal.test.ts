import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  createSqliteTestStore,
  closeTestStores,
  makeRepo
} from '../../persistence/persistence-test-harness'
import { Store } from '../../persistence/loading-store/store'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { SshConnectionStore } from '../../ssh/targets/ssh-connection-store'
import {
  setSshTargetRegistryStore,
  setSshTargetMutations
} from '../../ssh/targets/ssh-target-registry'
import { setCurrentRuntime, setPersistedStore } from './ssh-ipc-context'
import { registerSshTargetCrudHandlers } from './ssh-target-crud-handlers'
import { runTargetLifecycle } from './ssh-target-lifecycle-queue'
import { toSshExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { SshOperation } from '../../ssh/application/ssh-application-requests'
import { composeWorktreeId } from '../../../shared/worktree/id'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { prepareSshProjectRemoval } from './ssh-target-project-removal'

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-ssh-claim-'))
  const dataFile = join(dir, 'data.json')
  onTestFinished(async () => {
    setCurrentRuntime(undefined)
    setPersistedStore(null)
    setSshTargetRegistryStore(null)
    setSshTargetMutations(null)
    vi.restoreAllMocks()
    await closeTestStores()
    rmSync(dir, { recursive: true, force: true })
  })
  const store = createSqliteTestStore(Store, { dataFile })
  const connections = new SshConnectionStore(store)
  const target = connections.addTarget({
    host: 'host.invalid',
    label: 'fixture',
    port: 22,
    username: 'test'
  })
  const hostId = toSshExecutionHostId(target.id)
  const repo = makeRepo({ connectionId: target.id, executionHostId: hostId })
  store.addRepo(repo)
  const runtime = new OrcaRuntimeService(store)
  setCurrentRuntime(runtime)
  setPersistedStore(store)
  return { dir, dataFile, store, target, hostId, repo, runtime, connections }
}

it('a deployment queued after the last project is forgotten sees the SSH target already gone', async () => {
  const { dataFile, store, target, hostId, repo, runtime, connections } = setup()
  const claims = connections.getOrcadRuntimeClaims()
  let queued: Promise<boolean> | undefined
  vi.spyOn(runtime, 'stopTerminalsForProject').mockImplementation(async () => {
    if (!store.getRepoForHost(repo.id, hostId)) {
      queued = runTargetLifecycle(target.id, async () => claims.preflight(target.id).claimable)
      await claims.flush()
    }
    return { stopped: 0 }
  })
  setSshTargetRegistryStore(connections)
  const handlers = new Map<string, SshOperation>()
  registerSshTargetCrudHandlers((channel, op) => handlers.set(channel, op))
  const result = await handlers.get('ssh:removeTargetWithProjects')!({
    id: target.id,
    projectIds: [repo.id],
    worktreeIds: []
  })
  expect(result).toEqual({ failedIds: [] })
  expect(await queued).toBe(false)
  await claims.flush()
  await closeTestStores()
  const restored = createSqliteTestStore(Store, { dataFile })
  expect(restored.getRepoForHost(repo.id, hostId)).toBeUndefined()
  expect(restored.getSshTarget(target.id)).toBeUndefined()
})

it.each([
  { readded: false, expected: undefined },
  { readded: true, expected: 'replacement' }
])(
  'retries only the original child after restart (project re-added: $readded)',
  async ({ readded, expected }) => {
    const { dir, dataFile, store, target, hostId, repo, runtime } = setup()
    const child = composeWorktreeId(repo.id, join(dir, 'child'))
    const other = composeWorktreeId(repo.id, join(dir, 'other'))
    for (const id of [child, other]) {
      store.setWorktreeMeta(hostWorktreeTarget({ id, hostId }), { displayName: 'saved' })
    }
    vi.spyOn(runtime, 'removeWorktreeMetadataAndHistory').mockRejectedValueOnce(
      new Error('unavailable')
    )
    const removal = prepareSshProjectRemoval(target.id, {
      projectIds: [repo.id],
      worktreeIds: [child]
    })
    await expect(removal.remove()).rejects.toThrow()
    await closeTestStores()

    const reopened = createSqliteTestStore(Store, { dataFile })
    expect(reopened.getRepoForHost(repo.id, hostId)).toBeUndefined()
    expect(reopened.getWorktreeMetaForHost(child, hostId)?.displayName).toBe('saved')
    if (readded) {
      reopened.addRepo({ ...repo, addedAt: repo.addedAt + 1 })
      reopened.setWorktreeMeta(hostWorktreeTarget({ id: child, hostId }), {
        displayName: 'replacement'
      })
      reopened.removeProjectForHost(repo)
    }
    setCurrentRuntime(new OrcaRuntimeService(reopened))
    setPersistedStore(reopened)
    await prepareSshProjectRemoval(target.id).remove()
    expect(reopened.getWorktreeMetaForHost(child, hostId)?.displayName).toBe(expected)
    expect(reopened.getWorktreeMetaForHost(other, hostId)?.displayName).toBe('saved')
  }
)
