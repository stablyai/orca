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
import {
  isPtyIdMintedForAnotherWorkspace,
  panesBoundToAnotherWorkspace
} from '../../../runtime/terminal/recovery/foreign-pane-bindings'
import { restoredPaneStartPlan } from '../../../runtime/terminal/recovery/restored-pane-start'
import { worktreePtyOwnership } from '../../../providers/pty/worktree-ownership'

// An old WSL bridge keyed the main checkout `C:\…`; listings now say `C:/…` (#57602 upgrade QA).
const backslashId = 'repo-1::C:\\Users\\dev\\gitproj'
const forwardId = 'repo-1::C:/Users/dev/gitproj'
const mixedId = 'repo-1::C:\\Users\\dev/gitproj'
const leadingForwardMixedId = 'repo-1::C:/Users\\dev\\gitproj'
const local = (id: string) => hostWorktreeTarget({ id, hostId: 'local' })
const tabs = (id: string, count: number) =>
  Array.from({ length: count }, (_, i) => terminalTab(`tab-${i}`, id, null, `pty-${id}-${i}`))

beforeEach(() => {
  // Windows startup GC drops missing checkouts idle 30 days, so keep the small seeded times recent.
  vi.setSystemTime(1_000)
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-separator-startup-'))
})
afterEach(async () => {
  vi.useRealTimers()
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

// Listings spell a drive worktree of a repo inside a distro `C:\…` (translateWslOutputPath).
it.each([
  ['kept', backslashId],
  ['moved back after an older version re-keyed it', forwardId]
])('keeps a distro repo’s drive worktree under its listed id: %s', async (_name, savedId) => {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app' }))
  written.setWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    activeWorktreeId: savedId,
    tabsByWorktree: { [savedId]: tabs(savedId, 2) }
  })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  const session = store.getWorkspaceSession()
  expect(Object.keys(session.tabsByWorktree)).toEqual([backslashId])
  expect(session.tabsByWorktree[backslashId]).toHaveLength(2)
  expect(session.activeWorktreeId).toBe(backslashId)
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
      [forwardId]: [terminalTab('tab-d', forwardId, null, 'pty-d')],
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
      [forwardId]: [terminalTab('tab-0', forwardId, null, 'pty-forward-0')],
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
  written.setWorktreeMeta(local(backslashId), {
    displayName: 'renamed-main',
    lastActivityAt: 100,
    sortOrder: 11
  })
  const listedRow = written.setWorktreeMeta(local(forwardId), {
    displayName: '',
    comment: 'newer note',
    lastActivityAt: 999,
    sortOrder: 42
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
  expect(store.getWorktreeMeta(forwardId)?.comment).toBe('newer note')
  expect(store.getWorktreeMeta(forwardId)?.instanceId).toBe(listedRow.instanceId)
  expect(store.getWorktreeMeta(forwardId)?.sortOrder).toBe(42)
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
  // The listed row keeps its identity and sidebar place.
  expect(store.getWorktreeMeta(forwardId)?.instanceId).toBe(listedRow.instanceId)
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

// The pane's terminal keeps the id it was minted under (`C:\…@@…`); after the re-key its tab sits
// under `C:/…`, and main must still treat that live terminal as the pane's own.
it('keeps a re-keyed pane bound to the live terminal minted under the old spelling', async () => {
  const ptyId = `${backslashId}@@a1b2c3d4`
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\gitproj' }))
  written.setWorktreeMeta(local(backslashId), { displayName: 'renamed-main', lastActivityAt: 100 })
  written.setWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [backslashId]: [terminalTab('tab-0', backslashId, null, ptyId)] },
    terminalLayoutsByTabId: {
      'tab-0': {
        root: null,
        activeLeafId: 'leaf-0',
        expandedLeafId: null,
        ptyIdsByLeafId: { 'leaf-0': ptyId }
      }
    }
  })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  const session = store.getWorkspaceSession()
  expect(session.tabsByWorktree?.[forwardId]?.map((t) => t.id)).toEqual(['tab-0'])
  expect(panesBoundToAnotherWorkspace(session)).toEqual([])
  const pane = { worktreeId: forwardId, tabId: 'tab-0', leafId: 'leaf-0' }
  expect(restoredPaneStartPlan(pane, ptyId)).toEqual({ sessionId: ptyId })
  expect(worktreePtyOwnership(forwardId)({ id: ptyId, cwd: '', title: '' })).toBe(true)
})

// Only the separator may differ: case, Unicode form, drive, repo and UNC spellings stay foreign.
it.each([
  ['repo-1::C:\\Users\\dev\\gitproj@@x', 'repo-1::C:/Users/dev/gitproj', false],
  ['repo-1::C:/Users/dev\\gitproj@@x', 'repo-1::C:\\Users\\dev/gitproj', false],
  ['repo-1::C:\\users\\dev\\gitproj@@x', 'repo-1::C:/Users/dev/gitproj', true],
  ['repo-1::c:\\Users\\dev\\gitproj@@x', 'repo-1::C:/Users/dev/gitproj', true],
  ['repo-1::C:\\Users\\dev\\Cafe\u0301@@x', 'repo-1::C:/Users/dev/Caf\u00e9', true],
  ['repo-1::D:\\Users\\dev\\gitproj@@x', 'repo-1::C:/Users/dev/gitproj', true],
  ['repo-2::C:\\Users\\dev\\gitproj@@x', 'repo-1::C:/Users/dev/gitproj', true],
  ['repo-1::\\\\wsl.localhost\\Ubuntu\\src@@x', 'repo-1:://wsl.localhost/Ubuntu/src', true],
  ['repo-1::/home/dev/a\\b@@x', 'repo-1::/home/dev/a/b', true]
])('treats %s as minted for another workspace than %s: %s', (ptyId, worktreeId, foreign) => {
  expect(isPtyIdMintedForAnotherWorkspace(ptyId, worktreeId)).toBe(foreign)
})

// No Git listing backs the startup re-key, so a case-sensitive folder's two checkouts that differ
// only by case or Unicode form must never be merged into one.
it.each([
  ['case', 'repo-1::C:\\Work\\App', 'repo-1::C:/work/app'],
  ['Unicode form', 'repo-1::C:\\Work\\Cafe\u0301', 'repo-1::C:/Work/Caf\u00e9']
])('never merges two checkouts that differ only by %s', async (_, oldId, otherId) => {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Work\\repo' }))
  written.setWorktreeMeta(local(oldId), { displayName: 'old', lastActivityAt: 100 })
  written.setWorktreeMeta(local(otherId), { displayName: 'other', lastActivityAt: 200 })
  written.setWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [oldId]: tabs(oldId, 2),
      [otherId]: [terminalTab('other', otherId, null, 'pty-other')]
    }
  })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  const moved = await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  const forwardOldId = oldId.replace(/\\/g, '/')
  expect([...moved]).toEqual([[oldId, forwardOldId]])
  const session = store.getWorkspaceSession()
  expect(session.tabsByWorktree?.[forwardOldId]?.map((t) => t.id)).toEqual(['tab-0', 'tab-1'])
  expect(session.tabsByWorktree?.[otherId]?.map((t) => t.id)).toEqual(['other'])
  expect(store.getWorktreeMeta(forwardOldId)?.displayName).toBe('old')
  expect(store.getWorktreeMeta(otherId)?.displayName).toBe('other')
  expect(store.getWorktreeMeta(otherId)?.priorWorktreeIds).toBeUndefined()
})

// Two stored ids that differ only in separators are one checkout, not an ambiguous listing; the
// second move must see the row the first one wrote, not overwrite it from a stale read.
it('re-keys mixed-separator spellings of one checkout onto the newer row', async () => {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\repo' }))
  written.setWorktreeMeta(local(backslashId), { displayName: 'named', lastActivityAt: 200 })
  written.setWorktreeMeta(local(mixedId), { displayName: 'older', lastActivityAt: 100 })
  written.setWorktreeMeta(local(leadingForwardMixedId), {
    displayName: 'oldest',
    lastActivityAt: 50
  })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  const moved = await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  expect(moved.get(backslashId)).toBe(forwardId)
  expect(moved.get(mixedId)).toBe(forwardId)
  expect(moved.get(leadingForwardMixedId)).toBe(forwardId)
  expect(store.getWorktreeMeta(forwardId)?.displayName).toBe('named')
  expect(store.getWorktreeMeta(backslashId)).toBeUndefined()
  expect(store.getWorktreeMeta(mixedId)).toBeUndefined()
  expect(store.getWorktreeMeta(leadingForwardMixedId)).toBeUndefined()
})

it('re-keys a lone mixed-separator id that starts with a forward slash', async () => {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\repo' }))
  written.setWorktreeMeta(local(leadingForwardMixedId), {
    displayName: 'mixed',
    lastActivityAt: 50
  })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  const moved = await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  expect([...moved]).toEqual([[leadingForwardMixedId, forwardId]])
  expect(store.getWorktreeMeta(forwardId)?.displayName).toBe('mixed')
  expect(store.getWorktreeMeta(leadingForwardMixedId)).toBeUndefined()
})

// A discovery backfill is never work: it loses to a named row of the same checkout whichever is
// stored (so moved) first, and the first move's prior-id stamp does not make it work.
it.each([
  ['backfill first', [backslashId, mixedId], mixedId],
  ['named first', [mixedId, backslashId], mixedId],
  ['named row already listed', [forwardId, backslashId], forwardId]
])('keeps the named row over a newer backfill-only row (%s)', async (_, seedOrder, namedId) => {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\repo' }))
  // Rows are read, so moved, in the order they were stored.
  for (const id of seedOrder) {
    written.setWorktreeMeta(
      local(id),
      id === namedId
        ? { displayName: 'named', comment: 'note', lastActivityAt: 100 }
        : { lastActivityAt: 300 }
    )
  }
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  for (const id of seedOrder.filter((id) => id !== forwardId)) {
    expect(store.getWorktreeMeta(id)).toBeUndefined()
  }
  expect(store.getWorktreeMeta(forwardId)?.displayName).toBe('named')
  expect(store.getWorktreeMeta(forwardId)?.comment).toBe('note')
})

// Orphan reconcile and history GC match prior ids exactly, so the surviving row keeps both sides'.
it.each([
  ['the moved row wins', 300],
  ['the listed row wins', 50]
])('keeps every prior id when two spellings merge (%s)', async (_, mixedActivity) => {
  const earlier = 'repo-1::C:/Users/dev/earlier'
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\repo' }))
  written.setWorktreeMeta(local(backslashId), { displayName: 'first', lastActivityAt: 100 })
  written.setWorktreeMeta(local(mixedId), {
    displayName: 'second',
    lastActivityAt: mixedActivity,
    priorWorktreeIds: [earlier]
  })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  expect([...(store.getWorktreeMeta(forwardId)?.priorWorktreeIds ?? [])].sort()).toEqual(
    [backslashId, earlier, mixedId].sort()
  )
})

// Moved row holds a superset [a, b] of the winning listed row's [a]: BASE_ONLY_FIELDS must keep
// newerValues from overwriting [a, b] with [a] when bothPriorIds returns {}.
it('keeps moved-row prior ids that are a superset of the winning listed row', async () => {
  const earlierA = 'repo-1::C:/Users/dev/earlier-a'
  const earlierB = 'repo-1::C:/Users/dev/earlier-b'
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\repo' }))
  written.setWorktreeMeta(local(forwardId), {
    displayName: 'winner',
    lastActivityAt: 300,
    priorWorktreeIds: [earlierA]
  })
  written.setWorktreeMeta(local(backslashId), {
    displayName: 'older',
    lastActivityAt: 100,
    priorWorktreeIds: [earlierA, earlierB]
  })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  expect([...(store.getWorktreeMeta(forwardId)?.priorWorktreeIds ?? [])].sort()).toEqual(
    [backslashId, earlierA, earlierB].sort()
  )
})

// Machine-set unread notifications must not blank an older named row's displayName and comment,
// while still carrying the newer unread state and timestamp forward in either direction.
it.each([
  ['named moved vs unread listed', backslashId, forwardId],
  ['named listed vs unread moved', forwardId, backslashId]
])('keeps an older named row and newer passive unread state (%s)', async (_, namedId, unreadId) => {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\repo' }))
  written.setWorktreeMeta(local(namedId), {
    displayName: 'named',
    comment: 'note',
    lastActivityAt: 100
  })
  written.setWorktreeMeta(local(unreadId), {
    displayName: '',
    isUnread: true,
    lastActivityAt: 999
  })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  const meta = store.getWorktreeMeta(forwardId)
  expect(meta?.displayName).toBe('named')
  expect(meta?.comment).toBe('note')
  expect(meta?.isUnread).toBe(true)
  expect(meta?.lastActivityAt).toBe(999)
})

// When both rows hold only backfill fields, the old row keeps its instanceId (preserving lineage)
// while carrying forward the newer lastActivityAt in either order.
it.each([
  ['listed is newer', 999, 100],
  ['moved is newer', 100, 999]
])(
  'keeps the old instanceId and newer lastActivityAt when two backfill-only rows merge (%s)',
  async (_, listedAt, staleAt) => {
    const written = createStore()
    written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\repo' }))
    written.setWorktreeMeta(local(forwardId), { lastActivityAt: listedAt })
    const oldRow = written.setWorktreeMeta(local(backslashId), { lastActivityAt: staleAt })
    await written.flushPendingOrThrowAsync()
    await closeTestStores()
    const store = createStore()

    await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
    expect(store.getWorktreeMeta(forwardId)?.instanceId).toBe(oldRow.instanceId)
    expect(store.getWorktreeMeta(forwardId)?.lastActivityAt).toBe(999)
    expect(store.getWorktreeMeta(backslashId)).toBeUndefined()
  }
)

it('re-keys every old id of a large repo in one pass, each to its own checkout', async () => {
  const count = 1000
  const oldIds = Array.from({ length: count }, (_, i) => `repo-1::C:\\Work\\wt-${i}`)
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Work\\repo' }))
  for (const [i, id] of oldIds.entries()) {
    written.setWorktreeMeta(local(id), { displayName: `wt-${i}`, lastActivityAt: i + 1 })
  }
  written.setWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: Object.fromEntries(oldIds.map((id) => [id, tabs(id, 1)]))
  })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  const moved = await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  expect(moved.size).toBe(count)
  const session = store.getWorkspaceSession()
  for (const [i, id] of oldIds.entries()) {
    const newId = `repo-1::C:/Work/wt-${i}`
    expect(store.getWorktreeMeta(newId)?.displayName).toBe(`wt-${i}`)
    expect(session.tabsByWorktree?.[newId]).toHaveLength(1)
    expect(session.tabsByWorktree?.[id]).toBeUndefined()
  }
})

// STA-23533 W2b: the second stale spelling's move must read the row the first move wrote, or it
// replaces that row and drops the first spelling's name, comment and links.
it('keeps the first move’s name, comment and links when a second stale spelling follows', async () => {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\repo' }))
  // Stored, so moved, first: the named, linked row.
  written.setWorktreeMeta(local(backslashId), {
    displayName: 'named',
    comment: 'note',
    linkedIssue: 42,
    linkedPR: 7,
    linkedLinearIssue: 'STA-1',
    lastActivityAt: 200
  })
  written.setWorktreeMeta(local(mixedId), { displayName: 'older', lastActivityAt: 100 })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()

  await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
  expect(store.getWorktreeMeta(forwardId)).toMatchObject({
    displayName: 'named',
    comment: 'note',
    linkedIssue: 42,
    linkedPR: 7,
    linkedLinearIssue: 'STA-1'
  })
  expect(store.getWorktreeMeta(backslashId)).toBeUndefined()
  expect(store.getWorktreeMeta(mixedId)).toBeUndefined()
})
