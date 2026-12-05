import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { worktreeIdentityKey } from '../../../../shared/worktree/id'
import { foldWorktreeSessionDestination } from '../../../persistence/tracking-repos/worktree-identity-session-merge'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import type { Store } from '../../../persistence/loading-store/store'
import { terminalTab } from '../../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import {
  rekeyWindowsSeparatorWorktreesAtStartup,
  rekeyWindowsSeparatorWorktreesForStartup
} from '../../../workspaces/catalog/windows-separator-startup'
import { hashWorktreeId } from '../../../pty/history/terminal-history-id'
import { buildDetectedGitWorktrees } from './ssh-worktree-fallback'

// An old WSL bridge keyed the main checkout `C:\…`; listings now say `C:/…` (#57602 upgrade QA).
const backslashId = 'repo-1::C:\\Users\\dev\\gitproj'
const forwardId = 'repo-1::C:/Users/dev/gitproj'
const local = (id: string) => hostWorktreeTarget({ id, hostId: 'local' })
const tabs = (id: string, count: number) =>
  Array.from({ length: count }, (_, i) => terminalTab(`tab-${i}`, id, null, null))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-separator-startup-'))
})
afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

async function upgradedStore(repoFields: Record<string, unknown> = {}): Promise<Store> {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\gitproj', ...repoFields }))
  written.setWorktreeMeta(local(backslashId), { displayName: 'renamed-main', lastActivityAt: 100 })
  written.setWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [backslashId]: tabs(backslashId, 4) }
  })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  return createStore()
}

it('re-keys stored backslash ids with their tabs before the renderer hydrates', async () => {
  const store = await upgradedStore()

  // Startup runs first; the renderer then hydrates what the store holds under the C:/ id.
  const historyRoot = join(testState.dir, 'terminal-history')
  mkdirSync(join(historyRoot, hashWorktreeId(backslashId)), { recursive: true })
  writeFileSync(join(historyRoot, hashWorktreeId(backslashId), 'bash_history'), 'ls\n')
  await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [historyRoot])
  // Up-arrow history is keyed by the id's hash, so it moves with the id.
  expect(existsSync(join(historyRoot, hashWorktreeId(forwardId), 'bash_history'))).toBe(true)
  expect(store.getWorkspaceSession().tabsByWorktree?.[forwardId]).toHaveLength(4)
  expect(store.getWorkspaceSession().tabsByWorktree?.[backslashId]).toBeUndefined()

  // Readers still holding the old id find the row.
  expect(store.getWorktreeMeta(forwardId)?.priorWorktreeIds).toContain(backslashId)

  // The first listing finds everything already under the listed id.
  const repo = store.getRepo('repo-1')!
  const main = buildDetectedGitWorktrees(store, repo, [
    {
      path: 'C:/Users/dev/gitproj',
      head: 'a',
      branch: 'refs/heads/main',
      isBare: false,
      isMainWorktree: true
    }
  ]).find((row) => row.id === forwardId)
  expect(main?.displayName).toBe('renamed-main')
})

it('leaves an upgraded folder main checkout under repo.path, as its listing keys it', async () => {
  const store = await upgradedStore({ folderUpgradeGitRootPath: 'C:/Users/dev/gitproj' })

  await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  expect(store.getWorkspaceSession().tabsByWorktree?.[backslashId]).toHaveLength(4)
  expect(store.getWorktreeMeta(backslashId)?.displayName).toBe('renamed-main')
})

// A folder project's id is its repo.path; no Git listing will ever spell it `C:/`.
it('never re-keys a folder project or its folder workspaces', async () => {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\gitproj', kind: 'folder' }))
  const workspaceId = `${backslashId}::workspace:00000000-0000-4000-8000-000000000001`
  written.setWorktreeMeta(local(backslashId), { displayName: 'localproj' })
  written.setWorktreeMeta(local(workspaceId), { displayName: 'second' })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  expect((await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])).size).toBe(0)
  expect(store.getWorktreeMeta(backslashId)?.displayName).toBe('localproj')
  expect(store.getWorktreeMeta(workspaceId)?.displayName).toBe('second')
  expect(store.getWorktreeMeta(forwardId)).toBeUndefined()
})

// An upgraded folder can still hold a folder-workspace instance under its `C:\` main spelling.
it('never re-keys an upgraded folder main checkout or its folder workspace ids', async () => {
  const store = await upgradedStore({ folderUpgradeGitRootPath: 'C:/Users/dev/gitproj' })
  const instanceId = `${backslashId}::workspace:00000000-0000-4000-8000-000000000002`
  store.setWorktreeMeta(local(instanceId), { displayName: 'instance' })

  await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  expect(store.getWorktreeMeta(instanceId)?.displayName).toBe('instance')
  expect(
    store.getWorktreeMeta(`${forwardId}::workspace:00000000-0000-4000-8000-000000000002`)
  ).toBeUndefined()
})

it('never throws, so a failed re-key cannot stop launch', async () => {
  const store = await upgradedStore()
  vi.spyOn(store, 'getRepos').mockImplementation(() => {
    throw new Error('corrupt repos')
  })
  await expect(rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])).resolves.toEqual(
    new Map()
  )
})

// Regression guard: Automation.workspaceId keeps the old `C:\` id, which `id:` selectors resolve
// only through their identity-key fallback; this fails if that key stops folding separators.
it('lets an automation pinned to the old id resolve the re-keyed worktree', () => {
  expect(worktreeIdentityKey(backslashId)).toBe(worktreeIdentityKey(forwardId))
  expect(worktreeIdentityKey(backslashId)).not.toBe(
    worktreeIdentityKey('repo-1::D:/Users/dev/gitproj')
  )
})

// A runtime or orcad store is not the authority over this profile, so startup never writes to it.
it('re-keys only for the authoritative desktop store on Windows', async () => {
  const store = await upgradedStore()

  const skipped = await rekeyWindowsSeparatorWorktreesForStartup(
    store,
    { storageAuthority: 'runtime', platform: 'win32' },
    async () => []
  )
  expect(skipped.size).toBe(0)
  expect(store.getWorktreeMeta(backslashId)?.displayName).toBe('renamed-main')

  const moved = await rekeyWindowsSeparatorWorktreesForStartup(
    store,
    { storageAuthority: 'desktop', platform: 'win32' },
    async () => []
  )
  expect(moved.get(backslashId)).toBe(forwardId)
})

// #57602 QA: a project used on the Windows runtime before switching to WSL keeps session residue
// under `C:/`; the move used to refuse there and strand the `C:\\` tabs.
it('moves the C:\\ tabs even when the C:/ id holds session residue from before the switch', async () => {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\gitproj' }))
  written.setWorktreeMeta(local(forwardId), { lastActivityAt: 50 })
  written.setWorktreeMeta(local(backslashId), { displayName: 'renamed-main', lastActivityAt: 100 })
  written.setWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [backslashId]: tabs(backslashId, 4), [forwardId]: [] }
  })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  expect(store.getWorkspaceSession().tabsByWorktree?.[forwardId]).toHaveLength(4)
})

it('appends the old tabs after the C:/ ones and keeps a live C:/ active tab', async () => {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\gitproj' }))
  written.setWorktreeMeta(local(backslashId), { displayName: 'renamed-main', lastActivityAt: 100 })
  written.setWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [forwardId]: [terminalTab('tab-d', forwardId, null, null)],
      [backslashId]: tabs(backslashId, 2)
    },
    activeTabIdByWorktree: { [forwardId]: 'tab-d', [backslashId]: 'tab-1' }
  })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  const session = store.getWorkspaceSession()
  expect(session.tabsByWorktree?.[forwardId]?.map((t) => t.id)).toEqual(['tab-d', 'tab-0', 'tab-1'])
  expect(session.activeTabIdByWorktree?.[forwardId]).toBe('tab-d')
})

it('takes the old active tab when the C:/ one points at no tab', async () => {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\gitproj' }))
  written.setWorktreeMeta(local(backslashId), { displayName: 'renamed-main', lastActivityAt: 100 })
  written.setWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [forwardId]: [], [backslashId]: tabs(backslashId, 2) },
    activeTabIdByWorktree: { [forwardId]: 'gone', [backslashId]: 'tab-1' }
  })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  expect(store.getWorkspaceSession().activeTabIdByWorktree?.[forwardId]).toBe('tab-1')
})

// A re-run (or a crash after a partial write) must not duplicate tabs.
it('never duplicates tabs when the merge runs again', () => {
  const session = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [forwardId]: [terminalTab('tab-0', forwardId, null, null)],
      [backslashId]: tabs(backslashId, 2)
    }
  }
  const once = foldWorktreeSessionDestination(session, backslashId, forwardId)
  expect(once?.tabsByWorktree[backslashId]?.map((t) => t.id)).toEqual(['tab-0', 'tab-1'])
  expect(once && foldWorktreeSessionDestination(once, backslashId, forwardId)).toBeNull()
})

// The kept layout must reach every merged tab, or the old tabs exist but never render.
it('puts every merged unified tab in a group the kept layout shows', () => {
  const unified = (id: string, worktreeId: string, groupId: string) => ({
    id,
    entityId: id,
    groupId,
    worktreeId,
    contentType: 'terminal' as const,
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  })
  const group = (id: string, worktreeId: string, tabOrder: string[]) => ({
    id,
    worktreeId,
    activeTabId: tabOrder[0] ?? null,
    tabOrder
  })
  const session = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {},
    unifiedTabs: {
      [forwardId]: [unified('td', forwardId, 'gd')],
      [backslashId]: [unified('t0', backslashId, 'gs'), unified('t1', backslashId, 'gs')]
    },
    tabGroups: {
      [forwardId]: [group('gd', forwardId, ['td'])],
      [backslashId]: [group('gs', backslashId, ['t0', 't1'])]
    },
    tabGroupLayouts: {
      [forwardId]: { type: 'leaf' as const, groupId: 'gd' },
      [backslashId]: { type: 'leaf' as const, groupId: 'gs' }
    },
    activeGroupIdByWorktree: { [forwardId]: 'gd', [backslashId]: 'gs' },
    activeTabIdByWorktree: { [forwardId]: 'td', [backslashId]: 't0' }
  }
  const merged = foldWorktreeSessionDestination(session, backslashId, forwardId)!
  const layout = merged.tabGroupLayouts?.[backslashId]
  expect(layout).toEqual({ type: 'leaf', groupId: 'gd' })
  const groups = merged.tabGroups?.[backslashId] ?? []
  const tabs = merged.unifiedTabs?.[backslashId] ?? []
  expect(tabs.map((t) => t.id)).toEqual(['td', 't0', 't1'])
  for (const tab of tabs) {
    const owner = groups.find((g) => g.id === tab.groupId)
    expect(owner?.id).toBe('gd')
    expect(owner?.tabOrder).toContain(tab.id)
  }
})

// #57602 QA profile: before the upgrade `C:/` already had a newer metadata row (and its identity
// alias) but no tabs, while the 4 tabs sat under `C:\\`. The listed row won, and the tabs stayed.
it('moves the C:\\ tabs even when the C:/ metadata row is newer and wins', async () => {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\gitproj' }))
  written.setWorktreeMeta(local(backslashId), { displayName: 'renamed-main', lastActivityAt: 100 })
  const listedRow = written.setWorktreeMeta(local(forwardId), {
    displayName: '',
    isUnread: true,
    lastActivityAt: 999
  })
  written.setWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [backslashId]: tabs(backslashId, 4) }
  })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  expect(store.getWorkspaceSession().tabsByWorktree?.[forwardId]).toHaveLength(4)
  expect(store.getWorkspaceSession().tabsByWorktree?.[backslashId]).toBeUndefined()
  // The newer listed row's values and identity stand.
  expect(store.getWorktreeMeta(forwardId)?.isUnread).toBe(true)
  expect(store.getWorktreeMeta(forwardId)?.instanceId).toBe(listedRow.instanceId)
  expect(store.getWorktreeMeta(forwardId)?.sortOrder).toBe(listedRow.sortOrder)
})

it('points the active group at the fold target when it named a folded group', () => {
  const group = (id: string, worktreeId: string, tabOrder: string[]) => ({
    id,
    worktreeId,
    activeTabId: tabOrder[0] ?? null,
    tabOrder
  })
  const session = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {},
    tabGroups: {
      [forwardId]: [group('gd', forwardId, ['td'])],
      [backslashId]: [group('gs', backslashId, ['t0'])]
    },
    // The C:/ side has no live active tab, so the C:\\ layout wins, but only C:/ names an active group.
    tabGroupLayouts: {
      [forwardId]: { type: 'leaf' as const, groupId: 'gd' },
      [backslashId]: { type: 'leaf' as const, groupId: 'gs' }
    },
    activeGroupIdByWorktree: { [forwardId]: 'gd' }
  }
  const merged = foldWorktreeSessionDestination(session, backslashId, forwardId)
  expect(merged?.tabGroupLayouts?.[backslashId]).toEqual({ type: 'leaf', groupId: 'gs' })
  expect(merged?.activeGroupIdByWorktree?.[backslashId]).toBe('gs')
})

// #57602 QA profile, exactly: `C:/` has only a metadata row (displayName "") and its alias, while
// the 4 tabs sit under a `C:\\` id that has no metadata row at all.
it('moves C:\\ tabs whose id has no metadata row of its own', async () => {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\gitproj' }))
  const listedRow = written.setWorktreeMeta(local(forwardId), { displayName: '', sortOrder: 42 })
  written.setWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [backslashId]: tabs(backslashId, 4) }
  })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()
  expect(store.getWorktreeMeta(backslashId)).toBeUndefined()

  await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  expect(store.getWorkspaceSession().tabsByWorktree?.[forwardId]).toHaveLength(4)
  expect(store.getWorkspaceSession().tabsByWorktree?.[backslashId]).toBeUndefined()
  // The listed row keeps its sidebar place.
  expect(store.getWorktreeMeta(forwardId)?.sortOrder).toBe(listedRow.sortOrder)
})

// #57602 QA profile (gitproj4): the WSL host's session partition still names the local `C:\\`
// worktree as its last active one; that pointer refused the whole move, stranding the tabs.
it('moves the tabs when another host partition only points at the old id as last active', async () => {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\gitproj' }))
  written.setWorktreeMeta(local(backslashId), { displayName: 'renamed-main', lastActivityAt: 200 })
  written.setWorktreeMeta(local(forwardId), { lastActivityAt: 100 })
  written.setWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [backslashId]: tabs(backslashId, 4) }
  })
  written.setWorkspaceSession(
    {
      ...getDefaultWorkspaceSession(),
      activeWorktreeId: backslashId,
      activeWorkspaceKey: `worktree:${backslashId}`
    },
    'runtime:wsl%3Aorca-qa-login'
  )
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  expect(store.getWorkspaceSession().tabsByWorktree?.[forwardId]).toHaveLength(4)
  expect(store.getWorktreeMeta(forwardId)?.displayName).toBe('renamed-main')
  // The WSL host's last-active pointer follows the move.
  const wsl = store.getWorkspaceSession('runtime:wsl%3Aorca-qa-login')
  expect(wsl.activeWorktreeId).toBe(forwardId)
  expect(wsl.activeWorkspaceKey).toBe(`worktree:${forwardId}`)
})

it('still refuses when another host partition holds saved tab rows for the old id', async () => {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\gitproj' }))
  written.setWorktreeMeta(local(backslashId), { displayName: 'renamed-main', lastActivityAt: 200 })
  written.setWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [backslashId]: tabs(backslashId, 4) }
  })
  written.setWorkspaceSession(
    {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [backslashId]: tabs(backslashId, 1) }
    },
    'runtime:wsl%3Aorca-qa-login'
  )
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  expect(
    store.adoptWorktreeIdentity(local(backslashId), forwardId, {
      replaceDestinationMeta: true,
      mergeDestination: true
    })
  ).toBe(false)
  expect(store.getWorkspaceSession().tabsByWorktree?.[backslashId]).toHaveLength(4)
})
