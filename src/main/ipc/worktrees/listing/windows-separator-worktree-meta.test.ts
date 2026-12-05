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

  it('keeps both entries when the forward-slash id already holds saved state', async () => {
    const { store: written, repo } = setup()
    written.setWorktreeMeta(local(forwardId), { displayName: 'Current task', sortOrder: 2 })
    const store = await reload(written)

    const task = buildDetectedGitWorktrees(store, repo, listed).find((r) => r.id === forwardId)
    expect(task?.displayName).toBe('Current task')
    // Never written over: the older entry stays for recovery.
    expect(store.getWorktreeMeta(backslashId)?.displayName).toBe('Old task')
  })

  it('never moves metadata to another drive or folder', async () => {
    const { store: written, repo } = setup()
    const store = await reload(written)

    buildDetectedGitWorktrees(store, repo, [row('D:/Users/dev/task'), row('C:/Users/dev/other')])
    expect(store.getWorktreeMeta(backslashId)?.displayName).toBe('Old task')
    expect(store.getWorktreeMeta('repo-1::D:/Users/dev/task')).toBeUndefined()
  })
})
