import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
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
import { rekeyWindowsSeparatorWorktreesAtStartup } from '../../../workspaces/catalog/windows-separator-startup'
import type * as DurableFileWrite from '../../../filesystem/durable-file-write'
import { hashWorktreeId } from '../../../pty/history/terminal-history-id'
import { buildDetectedGitWorktrees } from './ssh-worktree-fallback'
import { panesBoundToAnotherWorkspace } from '../../../runtime/terminal/recovery/foreign-pane-bindings'
import { restoredPaneStartPlan } from '../../../runtime/terminal/recovery/restored-pane-start'
import { worktreePtyOwnership } from '../../../providers/pty/worktree-ownership'

const duringMerge = vi.hoisted(() => ({ run: (): void => {} }))
vi.mock('../../../filesystem/durable-file-write', async (importActual) => {
  const actual = await importActual<typeof DurableFileWrite>()
  return {
    ...actual,
    writeTempFileDurable: async (...args: Parameters<typeof actual.writeTempFileDurable>) => {
      duringMerge.run()
      await actual.writeTempFileDurable(...args)
    }
  }
})

// An old WSL bridge keyed the main checkout `C:\…`; listings now say `C:/…` (#57602 upgrade QA).
const backslashId = 'repo-1::C:\\Users\\dev\\gitproj'
const forwardId = 'repo-1::C:/Users/dev/gitproj'
const local = (id: string) => hostWorktreeTarget({ id, hostId: 'local' })
const tabs = (id: string, count: number) =>
  Array.from({ length: count }, (_, i) => terminalTab(`tab-${i}`, id, null, `pty-${id}-${i}`))

beforeEach(() => {
  // Windows startup GC drops missing checkouts idle 30 days, so keep the small seeded times recent.
  vi.setSystemTime(1_000)
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-separator-startup-'))
})
afterEach(async () => {
  duringMerge.run = () => {}
  vi.useRealTimers()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

async function upgradedStore(repoFields: Record<string, unknown> = {}): Promise<Store> {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\gitproj', ...repoFields }))
  written.setWorktreeMeta(local(backslashId), { displayName: 'renamed-main', lastActivityAt: 100 })
  written.parts.sessionSnapshots.setWorkspaceSession({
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

it('keeps every history line a surviving shell or a crash leaves beside the merge', async () => {
  const store = await upgradedStore()
  const root = join(testState.dir, 'terminal-history')
  const history = (id: string) => join(root, hashWorktreeId(id), 'bash_history')
  for (const [id, lines] of [
    [backslashId, 'old\n'],
    [forwardId, 'new\n']
  ]) {
    mkdirSync(join(root, hashWorktreeId(id)), { recursive: true })
    writeFileSync(history(id), lines)
  }
  const start = () => rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [root])

  duringMerge.run = () => appendFileSync(history(backslashId), 'late\n')
  await start()
  expect(readFileSync(history(forwardId), 'utf8')).toBe('old\nnew\n')
  expect(readFileSync(history(backslashId), 'utf8')).toBe('late\n')

  // A crash here: the lines are taken, not yet merged.
  duringMerge.run = () => {
    throw new Error('crash')
  }
  await start()
  appendFileSync(history(backslashId), 'later\n')
  duringMerge.run = () => {}
  await start()
  const lines = readFileSync(history(forwardId), 'utf8').trim().split('\n')
  expect(lines.toSorted()).toEqual(['late', 'later', 'new', 'old'])
  expect(existsSync(history(backslashId))).toBe(false)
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

it('appends the old tabs after the C:/ ones and keeps a live C:/ active tab', async () => {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\gitproj' }))
  written.setWorktreeMeta(local(backslashId), { displayName: 'renamed-main', lastActivityAt: 100 })
  written.parts.sessionSnapshots.setWorkspaceSession({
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

it('still refuses when another host partition holds saved tab rows for the old id', async () => {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\gitproj' }))
  written.setWorktreeMeta(local(backslashId), { displayName: 'renamed-main', lastActivityAt: 200 })
  written.parts.sessionSnapshots.setWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [backslashId]: tabs(backslashId, 4) }
  })
  written.parts.sessionSnapshots.setWorkspaceSession(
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
  written.parts.sessionSnapshots.setWorkspaceSession({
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
  written.parts.sessionSnapshots.setWorkspaceSession({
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
