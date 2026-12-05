import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import type { Store } from '../../../persistence/loading-store/store'
import { terminalTab } from '../../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { buildDetectedGitWorktrees } from './ssh-worktree-fallback'

// Before #57602 a WSL Git listing keyed `C:\…`; every listing now keys `C:/…`, as Windows Git does.
const backslashId = 'repo-1::C:\\Users\\dev\\task'
const forwardId = 'repo-1::C:/Users/dev/task'
const local = (id: string) => hostWorktreeTarget({ id, hostId: 'local' })
const row = (path: string, isMainWorktree = false) => ({
  path,
  head: 'a',
  branch: 'refs/heads/task',
  isBare: false,
  isMainWorktree
})
const listed = [row('C:/Users/dev/repo', true), row('C:/Users/dev/task')]

describe('worktree metadata saved under a backslash drive path', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-separator-meta-'))
  })
  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  const setup = () => {
    const store = createStore()
    const repo = makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\repo' })
    store.addRepo(repo)
    store.setWorktreeMeta(local(backslashId), { displayName: 'Old task', sortOrder: 7 })
    return { store, repo }
  }
  const reload = async (store: Store): Promise<Store> => {
    await store.flushPendingOrThrowAsync()
    await closeTestStores()
    return createStore()
  }

  it('re-keys the metadata and sessions to the forward-slash id the listing uses', async () => {
    const { store: written, repo } = setup()
    written.setWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [backslashId]: [terminalTab('tab-1', backslashId, null, null)] }
    })
    const store = await reload(written)

    const task = buildDetectedGitWorktrees(store, repo, listed).find((r) => r.id === forwardId)
    expect(task?.displayName).toBe('Old task')
    expect(store.getWorktreeMeta(backslashId)).toBeUndefined()
    expect(Object.keys(store.getWorkspaceSession().tabsByWorktree ?? {})).toContain(forwardId)
  })

  it('moves everything, tabs included, onto a listed id holding only the scan stamp', async () => {
    const { store: written, repo } = setup()
    written.setWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [backslashId]: [terminalTab('tab-1', backslashId, null, null)] }
    })
    // What the runtime scan join writes for a listed checkout without metadata.
    written.setWorktreeMeta(local(forwardId), {})
    const store = await reload(written)

    const task = buildDetectedGitWorktrees(store, repo, listed).find((r) => r.id === forwardId)
    expect(task?.displayName).toBe('Old task')
    expect(store.getWorktreeMeta(backslashId)).toBeUndefined()
    expect(store.getWorkspaceSession().tabsByWorktree?.[forwardId]).toHaveLength(1)
  })

  it('keeps newer work under the listed id and fills in the old entry', async () => {
    const { store: written, repo } = setup()
    written.setWorktreeMeta(local(backslashId), { comment: 'old note', lastActivityAt: 100 })
    written.setWorktreeMeta(local(forwardId), { displayName: 'Current task', lastActivityAt: 200 })
    const store = await reload(written)

    const task = buildDetectedGitWorktrees(store, repo, listed).find((r) => r.id === forwardId)
    expect(task?.displayName).toBe('Current task')
    expect(store.getWorktreeMeta(forwardId)?.comment).toBe('old note')
    // Moved, not deleted.
    expect(store.getWorktreeMeta(backslashId)).toBeUndefined()
  })

  // Started on Windows, switched to WSL and kept working there: discovery's backfill under `C:/`
  // is newer but holds no work, so the WSL entry, its tabs and its name win (#57602 review).
  it('moves the WSL entry over a newer discovery backfill', async () => {
    const { store: written, repo } = setup()
    written.setWorktreeMeta(local(backslashId), {
      displayName: 'Renamed in WSL',
      comment: 'wsl note',
      lastActivityAt: 100
    })
    written.setWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [backslashId]: [terminalTab('tab-1', backslashId, null, null)] }
    })
    written.setWorktreeMeta(local(forwardId), { lastActivityAt: 999, projectId: 'project-1' })
    const store = await reload(written)

    const task = buildDetectedGitWorktrees(store, repo, listed).find((r) => r.id === forwardId)
    expect(task?.displayName).toBe('Renamed in WSL')
    const meta = store.getWorktreeMeta(forwardId)
    expect(meta?.comment).toBe('wsl note')
    expect(meta?.projectId).toBe('project-1')
    expect(store.getWorktreeMeta(backslashId)).toBeUndefined()
    expect(store.getWorkspaceSession().tabsByWorktree?.[forwardId]).toHaveLength(1)
  })

  it('never moves metadata to another drive or folder', async () => {
    const { store: written, repo } = setup()
    const store = await reload(written)

    buildDetectedGitWorktrees(store, repo, [row('D:/Users/dev/task'), row('C:/Users/dev/other')])
    expect(store.getWorktreeMeta(backslashId)?.displayName).toBe('Old task')
    expect(store.getWorktreeMeta('repo-1::D:/Users/dev/task')).toBeUndefined()
  })

  // The main checkout now takes repo.path's spelling, so a `C:/` id Windows Git keyed moves to it.
  it('moves the main checkout metadata to the repo.path id', async () => {
    const { store: written, repo } = setup()
    written.setWorktreeMeta(local('repo-1::C:/Users/dev/repo'), { displayName: 'Main' })
    const store = await reload(written)

    const main = buildDetectedGitWorktrees(store, repo, [row(repo.path, true)]).find(
      (r) => r.id === `repo-1::${repo.path}`
    )
    expect(main?.displayName).toBe('Main')
  })
})
