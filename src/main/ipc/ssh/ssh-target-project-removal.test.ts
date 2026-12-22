import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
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

it('a deployment queued after the last project is forgotten sees the SSH target already gone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-ssh-claim-'))
  const dataFile = join(dir, 'data.json')
  try {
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
    const claims = connections.getOrcadRuntimeClaims()
    let queued: Promise<boolean> | undefined
    vi.spyOn(runtime, 'stopTerminalsForProject').mockImplementation(async () => {
      if (!store.getRepoForHost(repo.id, hostId)) {
        queued = runTargetLifecycle(target.id, async () => claims.preflight(target.id).claimable)
        await claims.flush()
      }
      return { stopped: 0 }
    })
    setCurrentRuntime(runtime)
    setPersistedStore(store)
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
  } finally {
    setCurrentRuntime(undefined)
    setPersistedStore(null)
    setSshTargetRegistryStore(null)
    setSshTargetMutations(null)
    vi.restoreAllMocks()
    await closeTestStores()
    rmSync(dir, { recursive: true, force: true })
  }
})
