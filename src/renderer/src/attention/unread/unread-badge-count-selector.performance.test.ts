import { expect, it, vi } from 'vitest'
import type { Worktree } from '../../../../shared/worktree/types'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  environment,
  status
} from '@/components/sidebar/worktree-list/listing/host-status-test-fixtures'
import { createUnreadBadgeCountSelector } from './unread-badge-count-selector'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { noteWorktreeAgentActivity } from '@/store/slices/worktrees/session/worktree-agent-activity'
import type { ActivityStamps } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { applyRemoveWorktreeSuccessState } from '@/store/slices/worktrees/teardown/remove-worktree-store-cleanup'

// Perf contract (#46026): activity stamps and host health writes arrive several times a second at 100+ agents.
// Neither may cost the Dock any row reads, at N and 10N worktrees, folders and paired hosts alike, and a stamp
// must not replace a repo bucket or the folder list, nor copy the stamps already held.

const ROWS_PER_REPO = 10

let flagReads = 0
let checkedAt = 0

function counted<T extends object>(row: T, isUnread: boolean): T {
  Object.defineProperty(row, 'isUnread', {
    get() {
      flagReads += 1
      return isUnread
    },
    enumerable: true
  })
  return row
}

function worktree(index: number, isUnread: boolean): Worktree {
  const repoId = `repo-${Math.floor(index / ROWS_PER_REPO)}`
  return counted(makeWorktree({ id: `${repoId}::/wt-${index}`, repoId }), isUnread)
}

function folder(index: number): FolderWorkspace {
  return counted(
    {
      id: `folder-${index}`,
      projectGroupId: 'group-1',
      name: `folder-${index}`,
      folderPath: `/folders/folder-${index}`,
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1,
      createdAt: 1,
      updatedAt: 1
    },
    index % 2 === 0
  )
}

type Store = ReturnType<typeof createTestStore>

const stampKeys = (stamps: ActivityStamps): string[] => [...stamps.table.byKey.keys()]

function storeOfSize(size: number): Store {
  const worktreesByRepo: Record<string, Worktree[]> = {}
  for (let index = 0; index < size; index += 1) {
    const row = worktree(index, index % 2 === 0)
    ;(worktreesByRepo[row.repoId] ??= []).push(row)
  }
  const store = createTestStore()
  const hostCount = Math.max(1, size / 10)
  store
    .getState()
    .setRuntimeEnvironments(
      Array.from({ length: hostCount }, (_, index) => environment(`env-${index}`, `dev-${index}`))
    )
  store.setState({
    worktreesByRepo,
    folderWorkspaces: Array.from({ length: size }, (_, index) => folder(index)),
    hideWorkspacesFromOtherDevices: true
  })
  return store
}

function setHostReachable(store: Store, reachable: boolean, deviceId = 'dev-0'): void {
  store.getState().setRuntimeEnvironmentStatus('env-0', {
    status: reachable ? { ...status('env-0'), pairedDeviceId: deviceId } : null,
    checkedAt: (checkedAt += 1)
  })
}

function flagReadsAfter(store: Store, write: () => void): number {
  const select = createUnreadBadgeCountSelector()
  select(store.getState())
  flagReads = 0
  write()
  select(store.getState())
  return flagReads
}

it.each([100, 1_000])(
  'a worktree activity stamp keeps its bucket and reads no rows at %i',
  (size) => {
    const store = storeOfSize(size)
    const before = store.getState()
    expect(flagReadsAfter(store, () => before.bumpWorktreeActivity('repo-0::/wt-1'))).toBe(0)
    const after = store.getState()
    expect(after.worktreesByRepo).toBe(before.worktreesByRepo)
    const row = before.worktreesByRepo['repo-0']![1]!
    expect(stampKeys(after.worktreeActivityStamps)).toEqual([
      composeWorktreeHostIdentity(row.hostId, row.id)
    ])
  }
)

it.each([100, 1_000])(
  'a folder activity stamp keeps the folder list and reads no rows at %i',
  (size) => {
    const store = storeOfSize(size)
    const before = store.getState()
    const key = folderWorkspaceKey('folder-1')
    expect(flagReadsAfter(store, () => before.bumpWorktreeActivity(key))).toBe(0)
    const after = store.getState()
    expect(after.folderWorkspaces).toBe(before.folderWorkspaces)
    expect(stampKeys(after.folderActivityStamps)).toEqual([
      getFolderWorkspaceHostIdentity(before.folderWorkspaces[1]!)
    ])
    // The board reads worktree stamps only, so a folder stamp must leave that slot alone.
    expect(after.worktreeActivityStamps).toBe(before.worktreeActivityStamps)
  }
)

it('stamps stay bounded while workspaces are created and removed', () => {
  const store = storeOfSize(100)
  for (let cycle = 0; cycle < 50; cycle += 1) {
    const repoId = `cycle-${cycle}`
    const rows = Array.from({ length: 10 }, (_, index) =>
      makeWorktree({ id: `${repoId}::/wt-${index}`, repoId })
    )
    store.setState((s) => ({ worktreesByRepo: { ...s.worktreesByRepo, [repoId]: rows } }))
    rows.forEach((row) => store.getState().bumpWorktreeActivity(row.id))
    store.setState((s) => ({ worktreesByRepo: { ...s.worktreesByRepo, [repoId]: [] } }))
  }
  expect(store.getState().worktreeActivityStamps.table.byKey.size).toBeLessThanOrEqual(64)
})

it.each([100, 1_000])('a stamp writes into the held stamps without copying them at %i', (size) => {
  const store = storeOfSize(size)
  for (let index = 0; index < size; index += 1) {
    store.getState().bumpWorktreeActivity(`repo-${Math.floor(index / ROWS_PER_REPO)}::/wt-${index}`)
  }
  const before = store.getState().worktreeActivityStamps
  store.getState().bumpWorktreeActivity('repo-0::/wt-1')
  const after = store.getState().worktreeActivityStamps
  expect(after).not.toBe(before)
  expect(after.table).toBe(before.table)
  expect(after.table.byKey.size).toBe(size)
})

it('removing a workspace retires its stamps', () => {
  const store = storeOfSize(100)
  const state = store.getState()
  state.bumpWorktreeActivity('repo-0::/wt-1')
  state.bumpWorktreeActivity('repo-0::/wt-2')
  state.bumpWorktreeActivity(folderWorkspaceKey('folder-1'))
  applyRemoveWorktreeSuccessState(store.setState, 'repo-0::/wt-1', new Set())
  store.getState().purgeWorktreeTerminalState(['repo-0::/wt-2', folderWorkspaceKey('folder-1')])
  expect(store.getState().worktreeActivityStamps.table.byKey.size).toBe(0)
  expect(store.getState().folderActivityStamps.table.byKey.size).toBe(0)
})

it('agent activity inside the throttle window after a stamp writes nothing', () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(1_000_000)
    const store = storeOfSize(100)
    store.getState().bumpWorktreeActivity('repo-0::/wt-1')
    const after = store.getState()
    noteWorktreeAgentActivity(after, 'repo-0::/wt-1')
    expect(store.getState()).toBe(after)
  } finally {
    vi.useRealTimers()
  }
})

it.each([100, 1_000])('a same-pairing host status write keeps the pairing slot at %i', (size) => {
  const store = storeOfSize(size)
  setHostReachable(store, true)
  const pairings = store.getState().pairedDeviceIdByEnvironmentId
  const statuses = store.getState().runtimeStatusByEnvironmentId
  expect(flagReadsAfter(store, () => setHostReachable(store, false))).toBe(0)
  expect(store.getState().runtimeStatusByEnvironmentId).not.toBe(statuses)
  expect(store.getState().pairedDeviceIdByEnvironmentId).toBe(pairings)
})

it('a pairing change replaces the slot with the new device id', () => {
  const store = storeOfSize(100)
  setHostReachable(store, true, 'dev-moved')
  expect(store.getState().pairedDeviceIdByEnvironmentId.resolve().get('env-0')).toBe('dev-moved')
  expect(store.getState().pairedDeviceIdByEnvironmentId.resolve().get('env-1')).toBe('dev-1')
  const environments = store.getState().runtimeEnvironments
  store.getState().setRuntimeEnvironments([...environments, environment('env-new', 'dev-new')])
  expect(store.getState().pairedDeviceIdByEnvironmentId.resolve().get('env-new')).toBe('dev-new')
  expect(store.getState().pairedDeviceIdByEnvironmentId.resolve().size).toBe(
    environments.length + 1
  )
})

it.each([100, 1_000])('an unread flip in one repo reads only that repo at %i', (size) => {
  const store = storeOfSize(size)
  const select = createUnreadBadgeCountSelector()
  const count = select(store.getState())
  flagReads = 0
  store.setState((s) => ({
    worktreesByRepo: {
      ...s.worktreesByRepo,
      'repo-0': Array.from({ length: ROWS_PER_REPO }, (_, index) => worktree(index, true))
    }
  }))
  expect(select(store.getState())).toBe(count + ROWS_PER_REPO / 2)
  expect(flagReads).toBe(ROWS_PER_REPO)
})

it.each([100, 1_000])('a catalog write that keeps every pairing reads no rows at %i', (size) => {
  const store = storeOfSize(size)
  const environments = store.getState().runtimeEnvironments
  expect(
    flagReadsAfter(store, () =>
      store
        .getState()
        .setRuntimeEnvironments(environments.map((entry) => ({ ...entry, name: `${entry.name}!` })))
    )
  ).toBe(0)
})

it.each([100, 1_000])('a stamp checks at most two held stamps at %i', (size) => {
  const store = storeOfSize(size)
  const rows = Object.values(store.getState().worktreesByRepo).flat()
  rows.forEach((row) => store.getState().bumpWorktreeActivity(row.id))
  // The last stamped row sits at the back, so the two oldest are removed rows.
  const survivor = rows.at(-1)!
  store.setState({ worktreesByRepo: { [survivor.repoId]: [survivor] } })
  store.getState().bumpWorktreeActivity(survivor.id)
  // Two removed rows retired; the survivor was already held.
  expect(store.getState().worktreeActivityStamps.table.byKey.size).toBe(size - 2)
})
