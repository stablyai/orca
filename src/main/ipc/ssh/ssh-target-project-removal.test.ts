import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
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
import { flushPendingWorktreeHistoryDeletions } from '../../pty/history/terminal-history-deletion'
import { hashWorktreeId } from '../../pty/history/terminal-history-id'
import * as historyPaths from '../../pty/history/terminal-history-paths'
import { withProjectWorktreeCreate } from '../../workspaces/creation/worktree-create-in-flight'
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

it.each(['failed child', 'refused project', 're-added project'])(
  'retries only confirmed history after restart (%s)',
  async (scenario) => {
    const { dir, dataFile, target, hostId, repo, runtime } = setup()
    const child = composeWorktreeId(repo.id, join(dir, 'child'))
    const other = composeWorktreeId(repo.id, join(dir, 'other'))
    const root = join(dir, 'terminal-history')
    vi.spyOn(historyPaths, 'getHistoryRoot').mockReturnValue(root)
    const history = (id: string) => join(root, hashWorktreeId(id))
    for (const id of [child, other]) {
      mkdirSync(history(id), { recursive: true })
    }
    const removal = prepareSshProjectRemoval(target.id, {
      projectIds: [repo.id],
      worktreeIds: [child]
    })
    const refused = scenario === 'refused project'
    if (refused) {
      await withProjectWorktreeCreate(repo, () => removal.remove())
    } else {
      vi.spyOn(runtime, 'removeWorktreeMetadataAndHistory').mockRejectedValueOnce(
        new Error('unavailable')
      )
      await expect(removal.remove()).rejects.toThrow()
    }
    await closeTestStores()

    const reopened = createSqliteTestStore(Store, { dataFile })
    expect(Boolean(reopened.getRepoForHost(repo.id, hostId))).toBe(refused)
    expect(existsSync(history(child))).toBe(true)
    if (scenario === 're-added project') {
      reopened.addRepo({ ...repo, addedAt: repo.addedAt + 1 })
      reopened.removeProjectForHost(repo)
    }
    setCurrentRuntime(new OrcaRuntimeService(reopened))
    setPersistedStore(reopened)
    const selection = refused ? { projectIds: [repo.id], worktreeIds: [] } : undefined
    await prepareSshProjectRemoval(target.id, selection).remove()
    await flushPendingWorktreeHistoryDeletions()
    expect(existsSync(history(child))).toBe(scenario === 're-added project')
    expect(existsSync(history(other))).toBe(true)
  }
)

it('reports each remaining workspace of a refused project and keeps at least the root when none are listed', async () => {
  const { dir, store, target, hostId, repo, connections } = setup()
  const removable = makeRepo({
    id: 'r2',
    path: join(dir, 'r2'),
    connectionId: target.id,
    executionHostId: hostId
  })
  const folderPath = join(dir, 'folder')
  const emptyFolder = makeRepo({
    id: 'r3',
    path: folderPath,
    kind: 'folder',
    connectionId: target.id,
    executionHostId: hostId
  })
  store.addRepo(removable)
  store.addRepo(emptyFolder)
  setSshTargetRegistryStore(connections)
  const handlers = new Map<string, SshOperation>()
  registerSshTargetCrudHandlers((channel, op) => handlers.set(channel, op))

  const main = 'r1::/repo'
  const child1 = composeWorktreeId(repo.id, join(dir, 'wt-1'))
  const child2 = composeWorktreeId(repo.id, join(dir, 'wt-2'))
  const removableMain = `r2::${removable.path}`
  const removableChild = composeWorktreeId(removable.id, join(dir, 'r2-wt-1'))

  const result = await withProjectWorktreeCreate(repo, () =>
    withProjectWorktreeCreate(emptyFolder, async () =>
      handlers.get('ssh:removeTargetWithProjects')!({
        id: target.id,
        projectIds: [repo.id, removable.id, emptyFolder.id],
        worktreeIds: [main, child1, child2, removableMain, removableChild]
      })
    )
  )

  expect(result).toEqual({
    failedIds: [main, `r3::${folderPath}`, child1, child2]
  })
  expect(store.getRepoForHost(removable.id, hostId)).toBeUndefined()
  expect(store.getRepoForHost(repo.id, hostId)).toBeDefined()
  expect(store.getRepoForHost(emptyFolder.id, hostId)).toBeDefined()
  expect(store.getSshTarget(target.id)).toBeDefined()
})
