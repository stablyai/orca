import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { getDefaultWorkspaceSession } from '../../../../shared/topo-profiles/constants'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import type { Store } from '../../../persistence/loading-store/store'
import { terminalTab } from '../../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { buildDetectedGitWorktrees } from './ssh-worktree-fallback'
import { listUnavailableLocalWorktrees } from './unavailable-local-worktree-listing'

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
<<<<<<< HEAD
    testState.dir = mkdtempSync(join(tmpdir(), 'topo-separator-meta-'))
=======
    // Windows startup GC drops missing checkouts idle 30 days, so keep the small seeded times recent.
    vi.setSystemTime(1_000)
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-separator-meta-'))
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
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

  it('keeps the listed entry, instance id included, on a tie', async () => {
    const { store: written, repo } = setup()
    written.setWorktreeMeta(local(backslashId), { lastActivityAt: 100 })
    const listedMeta = written.setWorktreeMeta(local(forwardId), {
      displayName: 'Listed',
      lastActivityAt: 100
    })
    const store = await reload(written)

    buildDetectedGitWorktrees(store, repo, listed)
    const meta = store.getWorktreeMeta(forwardId)
    expect(meta?.displayName).toBe('Listed')
    expect(meta?.instanceId).toBe(listedMeta.instanceId)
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
    written.setWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [forwardId]: [terminalTab('tab-2', forwardId, null, null)] }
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

  it('still refuses for any caller that does not ask to merge', async () => {
    const { store: written } = setup()
    written.setWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [forwardId]: [terminalTab('tab-2', forwardId, null, null)] }
    })
    const store = await reload(written)

    expect(store.adoptWorktreeIdentity(local(backslashId), forwardId)).toBe(false)
    expect(
      store.adoptWorktreeIdentity(local(backslashId), forwardId, { replaceDestinationMeta: true })
    ).toBe(false)
    expect(store.getWorktreeMeta(backslashId)?.displayName).toBe('Old task')
  })

  // An old WSL bridge keyed the main checkout by repo.path (`C:\…`); listings now say `C:/…`.
  it('moves main checkout metadata from the repo.path id to the listed C:/ id', async () => {
    const { store: written, repo } = setup()
    written.setWorktreeMeta(local(`repo-1::${repo.path}`), { displayName: 'Main' })
    const store = await reload(written)

    const main = buildDetectedGitWorktrees(store, repo, [row('C:/Users/dev/repo', true)]).find(
      (r) => r.id === 'repo-1::C:/Users/dev/repo'
    )
    expect(main?.displayName).toBe('Main')
  })

  it('keeps the C:/ main checkout id while the project is unavailable', async () => {
    const { store: written, repo } = setup()
    const store = await reload(written)

    const rows = listUnavailableLocalWorktrees(store, repo, {})
    expect(rows.map((r) => r.id)).toContain('repo-1::C:/Users/dev/repo')
  })

  // An upgraded folder's listing keeps repo.path's spelling (preserveFolderUpgradeWorktreePath).
  it('keeps the repo.path main checkout id of an upgraded folder while unavailable', async () => {
    const { store: written } = setup()
    const store = await reload(written)
    const upgraded = makeRepo({
      id: 'repo-1',
      kind: 'git',
      path: 'C:\\Users\\dev\\repo',
      folderUpgradeGitRootPath: 'C:/Users/dev/repo'
    })

    const rows = listUnavailableLocalWorktrees(store, upgraded, {})
    expect(rows.map((r) => r.id)).toContain('repo-1::C:\\Users\\dev\\repo')
  })

  it('leaves an upgraded folder main checkout under repo.path during listing', async () => {
    const written = createStore()
    const upgraded = makeRepo({
      id: 'repo-1',
      kind: 'git',
      path: 'C:\\Users\\dev\\repo',
      folderUpgradeGitRootPath: 'C:/Users/dev/repo'
    })
    written.addRepo(upgraded)
    written.setWorktreeMeta(local('repo-1::C:\\Users\\dev\\repo'), { displayName: 'Upgraded' })
    const store = await reload(written)

    const main = buildDetectedGitWorktrees(store, upgraded, [row('C:/Users/dev/repo', true)]).find(
      (r) => r.id === 'repo-1::C:\\Users\\dev\\repo'
    )
    expect(main?.displayName).toBe('Upgraded')
    expect(store.getWorktreeMeta('repo-1::C:\\Users\\dev\\repo')?.displayName).toBe('Upgraded')
    expect(store.getWorktreeMeta('repo-1::C:/Users/dev/repo')).toBeUndefined()
  })

  // On Windows the runtime catalog collapses case-only rows before adoption runs, and removed rows
  // can differ only by case or Unicode form; listing-time adoption must only match separator changes.
  it.each([
    ['case-only forward-slash sibling', 'repo-1::C:/Users/dev/TASK', 'C:/Users/dev/task'],
    ['case-only backslash sibling', 'repo-1::C:\\Users\\dev\\TASK', 'C:/Users/dev/task'],
    ['Unicode-form sibling', 'repo-1::C:\\Users\\dev\\Cafe\u0301', 'C:/Users/dev/Caf\u00e9']
  ])('never adopts a %s during listing', async (_, siblingId, listedPath) => {
    const written = createStore()
    const repo = makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\repo' })
    written.addRepo(repo)
    const listedId = `repo-1::${listedPath}`
    written.setWorktreeMeta(local(siblingId), { displayName: 'Sibling', lastActivityAt: 300 })
    written.setWorktreeMeta(local(listedId), { displayName: 'Listed', lastActivityAt: 100 })
    written.setWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [siblingId]: [terminalTab('tab-s', siblingId, null, null)] }
    })
    const store = await reload(written)

    buildDetectedGitWorktrees(store, repo, [row('C:/Users/dev/repo', true), row(listedPath)])
    expect(store.getWorktreeMeta(listedId)?.displayName).toBe('Listed')
    expect(store.getWorktreeMeta(listedId)?.priorWorktreeIds).toBeUndefined()
    expect(store.getWorktreeMeta(siblingId)?.displayName).toBe('Sibling')
    expect(store.getWorkspaceSession().tabsByWorktree?.[siblingId]?.map((t) => t.id)).toEqual([
      'tab-s'
    ])
    expect(store.getWorkspaceSession().tabsByWorktree?.[listedId]).toBeUndefined()
  })

  // Listing-time adoption keeps both rows' priorWorktreeIds even when the listed row wins or refuses.
  it('merges priorWorktreeIds onto the listed row when the listed row wins or refuses', async () => {
    const earlierA = 'repo-1::C:/Users/dev/earlier-a'
    const earlierB = 'repo-1::C:/Users/dev/earlier-b'
    const { store: w1, repo } = setup()
    w1.setWorktreeMeta(local(backslashId), {
      displayName: 'Old task',
      lastActivityAt: 100,
      priorWorktreeIds: [earlierA, earlierB]
    })
    w1.setWorktreeMeta(local(forwardId), {
      displayName: 'Newer listed',
      lastActivityAt: 200
    })
    const s1 = await reload(w1)

    buildDetectedGitWorktrees(s1, repo, listed)
    expect([...(s1.getWorktreeMeta(forwardId)?.priorWorktreeIds ?? [])].sort()).toEqual(
      [earlierA, earlierB].sort()
    )

    // Refused move (listed id has tabs, stale row is newer): both sides' prior ids survive.
    const { store: w2, repo: repo2 } = setup()
    w2.setWorktreeMeta(local(backslashId), {
      displayName: 'Newer stale',
      lastActivityAt: 300,
      priorWorktreeIds: [earlierB]
    })
    w2.setWorktreeMeta(local(forwardId), {
      displayName: 'Older listed',
      lastActivityAt: 100,
      priorWorktreeIds: [earlierA]
    })
    w2.setWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [forwardId]: [terminalTab('tab-2', forwardId, null, null)] }
    })
    const s2 = await reload(w2)

    buildDetectedGitWorktrees(s2, repo2, listed)
    expect([...(s2.getWorktreeMeta(forwardId)?.priorWorktreeIds ?? [])].sort()).toEqual(
      [earlierA, earlierB].sort()
    )
  })

  // Unnamed old C:\ row with tabs vs newer discovery-backfilled C:/ row: the old row must still
  // move (keeping its tabs and instanceId for lineage) while carrying the newer lastActivityAt.
  it('moves an unnamed old row with tabs onto a newer discovery-backfilled listed row', async () => {
    const written = createStore()
    const repo = makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\repo' })
    written.addRepo(repo)
    const oldMeta = written.setWorktreeMeta(local(backslashId), { lastActivityAt: 100 })
    written.setWorktreeMeta(local(forwardId), { lastActivityAt: 999 })
    written.setWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [backslashId]: [terminalTab('tab-1', backslashId, null, null)] }
    })
    const store = await reload(written)

    buildDetectedGitWorktrees(store, repo, listed)
    expect(store.getWorktreeMeta(backslashId)).toBeUndefined()
    expect(store.getWorkspaceSession().tabsByWorktree?.[forwardId]?.map((t) => t.id)).toEqual([
      'tab-1'
    ])
    expect(store.getWorktreeMeta(forwardId)?.instanceId).toBe(oldMeta.instanceId)
    expect(store.getWorktreeMeta(forwardId)?.lastActivityAt).toBe(999)
  })

  // Refused move against a newer passive-unread listed row keeps its unread flag and timestamp.
  it('preserves newer passive unread state on a refused listing-time move', async () => {
    const { store: written, repo } = setup()
    written.setWorktreeMeta(local(backslashId), {
      displayName: 'Old task',
      comment: 'kept note',
      lastActivityAt: 100
    })
    written.setWorktreeMeta(local(forwardId), {
      displayName: '',
      isUnread: true,
      lastActivityAt: 999
    })
    written.setWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [forwardId]: [terminalTab('tab-2', forwardId, null, null)] }
    })
    const store = await reload(written)

    buildDetectedGitWorktrees(store, repo, listed)
    const meta = store.getWorktreeMeta(forwardId)
    expect(meta?.displayName).toBe('Old task')
    expect(meta?.comment).toBe('kept note')
    expect(meta?.isUnread).toBe(true)
    expect(meta?.lastActivityAt).toBe(999)
  })

  // Listing-time listed-row-wins branch carries newer passive unread/activity from the stale row,
  // while an older unread row never re-marks a newer read row.
  it('carries newer passive unread state onto a winning listed row without resurrecting older unread', async () => {
    const { store: w1, repo } = setup()
    w1.setWorktreeMeta(local(backslashId), {
      displayName: '',
      isUnread: true,
      lastActivityAt: 999
    })
    w1.setWorktreeMeta(local(forwardId), {
      displayName: 'Listed',
      isUnread: false,
      lastActivityAt: 100
    })
    const s1 = await reload(w1)

    buildDetectedGitWorktrees(s1, repo, listed)
    expect(s1.getWorktreeMeta(forwardId)?.displayName).toBe('Listed')
    expect(s1.getWorktreeMeta(forwardId)?.isUnread).toBe(true)
    expect(s1.getWorktreeMeta(forwardId)?.lastActivityAt).toBe(999)

    const { store: w2, repo: repo2 } = setup()
    w2.setWorktreeMeta(local(backslashId), {
      displayName: '',
      isUnread: true,
      lastActivityAt: 50
    })
    w2.setWorktreeMeta(local(forwardId), {
      displayName: 'Listed',
      isUnread: false,
      lastActivityAt: 200
    })
    const s2 = await reload(w2)

    buildDetectedGitWorktrees(s2, repo2, listed)
    expect(s2.getWorktreeMeta(forwardId)?.isUnread).toBe(false)
    expect(s2.getWorktreeMeta(forwardId)?.lastActivityAt).toBe(200)
  })
})
