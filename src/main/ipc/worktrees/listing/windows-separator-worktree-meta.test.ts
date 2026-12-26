import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
    // Windows startup GC drops missing checkouts idle 30 days, so keep the small seeded times recent.
    vi.setSystemTime(1_000)
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-separator-meta-'))
  })
  afterEach(async () => {
    vi.useRealTimers()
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
    written.parts.sessionSnapshots.setWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [backslashId]: [terminalTab('tab-1', backslashId, null, 'pty-1')] }
    })
    const store = await reload(written)

    const task = buildDetectedGitWorktrees(store, repo, listed).find((r) => r.id === forwardId)
    expect(task?.displayName).toBe('Old task')
    expect(store.getWorktreeMeta(backslashId)).toBeUndefined()
    expect(Object.keys(store.getWorkspaceSession().tabsByWorktree ?? {})).toContain(forwardId)
  })

  it('keeps newer work under the listed id, explicit values included, filling only absent fields', async () => {
    const { store: written, repo } = setup()
    written.setWorktreeMeta(local(backslashId), { projectId: 'project-old', lastActivityAt: 100 })
    // The user cleared the name under the listed id after the old entry was written.
    written.setWorktreeMeta(local(forwardId), {
      displayName: '',
      comment: 'kept note',
      lastActivityAt: 200
    })
    const store = await reload(written)

    buildDetectedGitWorktrees(store, repo, listed)
    const meta = store.getWorktreeMeta(forwardId)
    expect(meta?.displayName).toBe('')
    expect(meta?.projectId).toBe('project-old')
    // Left in place, never deleted.
    expect(store.getWorktreeMeta(backslashId)?.displayName).toBe('Old task')
  })

  it('never moves metadata to another drive or folder', async () => {
    const { store: written, repo } = setup()
    const store = await reload(written)

    buildDetectedGitWorktrees(store, repo, [row('D:/Users/dev/task'), row('C:/Users/dev/other')])
    expect(store.getWorktreeMeta(backslashId)?.displayName).toBe('Old task')
    expect(store.getWorktreeMeta('repo-1::D:/Users/dev/task')).toBeUndefined()
  })

  // The fill lands on the old entry before the move; a refused move loses nothing, and the newer
  // old entry's values still win on the listed id.
  // Only startup merges sessions: a live renderer's next session write would drop merged tabs.
  it('refuses the move while listing when the listed id has tabs of its own', async () => {
    const { store: written, repo } = setup()
    written.setWorktreeMeta(local(backslashId), { lastActivityAt: 300 })
    written.setWorktreeMeta(local(forwardId), {
      displayName: 'Listed',
      projectId: 'project-1',
      lastActivityAt: 100
    })
    written.parts.sessionSnapshots.setWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [forwardId]: [terminalTab('tab-2', forwardId, null, 'pty-2')] }
    })
    const store = await reload(written)

    buildDetectedGitWorktrees(store, repo, listed)
    expect(store.getWorktreeMeta(forwardId)?.displayName).toBe('Old task')
    expect(store.getWorktreeMeta(forwardId)?.projectId).toBe('project-1')
    expect(store.getWorktreeMeta(backslashId)?.displayName).toBe('Old task')
    expect(store.getWorkspaceSession().tabsByWorktree?.[forwardId]?.map((t) => t.id)).toEqual([
      'tab-2'
    ])
  })
})
