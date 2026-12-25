import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { terminalTab } from '../../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import { invalidateWorktreeCatalogForRepo } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { holdInFlightWorktreeCreate } from '../../../workspaces/creation/worktree-create-in-flight'
import {
  pendingWorktreeRemovals,
  recordedWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'
import { OrcaRuntimeService } from '../../orca-runtime'
import { scanLocalRepoWorktreesForResolution } from './repo-worktree-resolution-scan'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))
vi.mock('./repo-worktree-resolution-scan', () => ({
  scanLocalRepoWorktreesForResolution: vi.fn()
}))

afterEach(async () => {
  invalidateWorktreeCatalogForRepo('r1')
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

function fixture() {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-observation-'))
  const store = createStore()
  const repo = makeRepo({ path: testState.dir })
  store.addRepo(repo)
  const main = {
    path: repo.path,
    branch: 'refs/heads/main',
    head: '',
    isBare: false,
    isMainWorktree: true
  }
  const task = {
    ...main,
    path: join(repo.path, 'task'),
    branch: 'refs/heads/task',
    isMainWorktree: false
  }
  vi.mocked(scanLocalRepoWorktreesForResolution).mockResolvedValue({
    ok: true,
    worktrees: [main, task]
  })
  return { store, repo, runtime: new OrcaRuntimeService(store), task }
}

it('leaves missing checkout state and cleanup claims to the next host listing', async () => {
  const { store, repo, runtime } = fixture()
  const id = `r1::${join(repo.path, 'missing')}`
  const target = hostWorktreeTarget({ id, hostId: 'local' })
  store.setWorktreeMeta(target, { displayName: 'Saved' })
  store.setWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [id]: [terminalTab('saved', id, null, null)] }
  })
  store.setWorktreeLineage(target, {
    worktreeId: id,
    worktreeInstanceId: 'child',
    parentWorktreeId: `r1::${repo.path}`,
    parentWorktreeInstanceId: 'parent',
    origin: 'manual',
    capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
    createdAt: 1
  })
  for (const verifyNow of [false, true]) {
    const result = await runtime.listDetectedWorktreesForResolvedRepo(repo, {
      observationOnly: true,
      verifyNow
    })
    expect(result.authoritative).toBe(true)
    expect(store.getWorktreeMeta(id)?.displayName).toBe('Saved')
    expect(store.getWorkspaceSession().tabsByWorktree[id]).toHaveLength(1)
    expect(store.getAllWorktreeLineage()[id]).toBeDefined()
  }
  await runtime.listDetectedWorktreesForResolvedRepo(repo)
  expect(store.getWorktreeMeta(id)).toBeUndefined()
  expect(store.getWorkspaceSession().tabsByWorktree[id]).toBeUndefined()
  expect(store.getAllWorktreeLineage()[id]).toBeUndefined()
})

it('marks registered removals on cached observations even without write verification', async () => {
  const { repo, runtime, task } = fixture()
  const read = () => runtime.listDetectedWorktreesForResolvedRepo(repo, { observationOnly: true })
  const worktreeId = `r1::${task.path}`
  const record = {
    worktreeId,
    repoId: repo.id,
    repoPath: repo.path,
    worktreePath: task.path,
    branch: 'task',
    head: '',
    deleteBranch: false,
    force: false,
    requestedAt: 1
  }
  expect((await read()).worktrees).toContainEqual(expect.objectContaining({ id: worktreeId }))
  recordedWorktreeRemovals.add(record)
  pendingWorktreeRemovals.set(worktreeId, record)
  try {
    expect((await read()).worktrees.find((row) => row.id === worktreeId)?.removing).toBe(true)
  } finally {
    pendingWorktreeRemovals.delete(worktreeId)
  }
})

it('checks Windows registrations before folder upgrade folds case variants', async () => {
  const { repo, runtime, task } = fixture()
  const upgraded = { ...repo, kind: 'git' as const, folderUpgradeGitRootPath: repo.path }
  vi.mocked(scanLocalRepoWorktreesForResolution).mockResolvedValue({
    ok: true,
    worktrees: [
      { ...task, path: repo.path, isMainWorktree: true },
      { ...task, path: 'C:/wt/task' },
      { ...task, path: 'C:/wt/TASK' }
    ]
  })
  const ambiguousImportKeys = new Set<string>()
  const result = await runtime.listDetectedWorktreesForResolvedRepo(upgraded, {
    observationOnly: true,
    verifyNow: true,
    ambiguousImportKeys
  })
  expect(result.worktrees.map((row) => row.path)).toEqual([repo.path, 'C:/wt/task'])
  expect([...ambiguousImportKeys]).toEqual(['c:/wt/task'])
})

it('checks import keys before excluding worktrees still being created', async () => {
  const { repo, runtime, task } = fixture()
  const existing = { ...task, path: '/wt/caf\u00e9' }
  const creating = { ...task, path: '/wt/cafe\u0301' }
  vi.mocked(scanLocalRepoWorktreesForResolution).mockResolvedValue({
    ok: true,
    worktrees: [existing, creating, task]
  })
  const release = await holdInFlightWorktreeCreate(repo.id, creating.path)
  try {
    const ambiguousImportKeys = new Set<string>()
    const result = await runtime.listDetectedWorktreesForResolvedRepo(repo, {
      observationOnly: true,
      verifyNow: true,
      ambiguousImportKeys
    })
    expect(result.authoritative).toBe(true)
    expect(result.worktrees.map((row) => row.path)).toEqual([existing.path, task.path])
    expect([...ambiguousImportKeys]).toEqual([existing.path])
  } finally {
    release()
  }
})

it.each([
  ['/wt/cafe\u0301', '/wt/caf\u00e9'],
  ['C:\\wt\\task', 'C:/wt/task']
])('reads the metadata for %s without moving the saved identity', async (saved, listed) => {
  const { repo, runtime, store, task } = fixture()
  const id = `r1::${saved}`
  store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), {
    displayName: 'Pinned',
    displayNameIsPinned: true,
    instanceId: 'original'
  })
  vi.mocked(scanLocalRepoWorktreesForResolution).mockResolvedValue({
    ok: true,
    worktrees: [{ ...task, path: listed }]
  })
  const platform = process.platform
  try {
    Object.defineProperty(process, 'platform', {
      value: saved.startsWith('C:') ? 'win32' : 'darwin'
    })
    const result = await runtime.listDetectedWorktreesForResolvedRepo(repo, {
      observationOnly: true
    })
    expect(result.worktrees).toMatchObject([
      { path: listed, displayName: 'Pinned', instanceId: 'original' }
    ])
    expect(store.peekWorktreeMetaForHost(id, 'local')?.displayName).toBe('Pinned')
    expect(store.peekWorktreeMetaForHost(`r1::${listed}`, 'local')).toBeUndefined()
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
  }
})
