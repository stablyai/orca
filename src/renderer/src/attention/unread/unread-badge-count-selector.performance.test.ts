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
import { applyWorktreeUpdates } from '@/store/slices/worktrees/metadata/worktree-meta-update-application'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'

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

function instrumentBucketKeyReads(
  buckets: Record<string, Worktree[]>,
  onRead: (repoId: string) => void
): void {
  for (const repoId of Object.keys(buckets)) {
    const value = buckets[repoId]!
    Object.defineProperty(buckets, repoId, {
      get() {
        onRead(repoId)
        return value
      },
      enumerable: true,
      configurable: true
    })
  }
}

function withFlagAndArchiveReads(
  row: Worktree,
  isUnread: boolean,
  onFlagRead: () => void,
  onArchiveRead: () => void
): Worktree {
  const archived = row.isArchived
  Object.defineProperty(row, 'isUnread', {
    get() {
      onFlagRead()
      return isUnread
    },
    enumerable: true,
    configurable: true
  })
  Object.defineProperty(row, 'isArchived', {
    get() {
      onArchiveRead()
      return archived
    },
    enumerable: true,
    configurable: true
  })
  return row
}

// Perf contract (STA-20367): an unread flip updates only its changed repo bucket keys,
// never walking every repo bucket or rebuilding lineage for unrelated buckets, at N and 10N repos.
it.each([12, 120])(
  'an unread flip touches only the changed repo bucket keys at %i repos, even with hidden unread lineage',
  (repoCount) => {
    let unrelatedFlagReads = 0
    let unrelatedArchiveReads = 0
    const worktreesByRepo: Record<string, Worktree[]> = {}
    const owned = { runtimeOwnerEnvironmentId: 'env-0' }
    const hiddenParentId = 'repo-hidden::/wt-parent'
    const otherHiddenId = 'repo-hidden-other::/wt-other'
    const shownChildId = 'repo-child::/wt-child'

    const hiddenParent = makeWorktree({
      id: hiddenParentId,
      repoId: 'repo-hidden',
      instanceId: 'inst-parent',
      isUnread: true,
      creatorProvenance: { kind: 'host' },
      ...owned
    })
    const otherHidden = withFlagAndArchiveReads(
      makeWorktree({
        id: otherHiddenId,
        repoId: 'repo-hidden-other',
        instanceId: 'inst-other',
        isUnread: true,
        creatorProvenance: { kind: 'host' },
        ...owned
      }),
      true,
      () => {
        unrelatedFlagReads += 1
      },
      () => {
        unrelatedArchiveReads += 1
      }
    )
    const shownChild = withFlagAndArchiveReads(
      makeWorktree({
        id: shownChildId,
        repoId: 'repo-child',
        instanceId: 'inst-child',
        isUnread: false,
        creatorProvenance: { kind: 'paired-device', deviceId: 'dev-0' },
        ...owned
      }),
      false,
      () => {
        unrelatedFlagReads += 1
      },
      () => {
        unrelatedArchiveReads += 1
      }
    )
    worktreesByRepo['repo-hidden'] = [hiddenParent]
    worktreesByRepo['repo-hidden-other'] = [otherHidden]
    worktreesByRepo['repo-child'] = [shownChild]

    for (let repoIndex = 0; repoIndex < repoCount; repoIndex += 1) {
      const repoId = `repo-${repoIndex}`
      const isHotRepo = repoIndex < 2
      worktreesByRepo[repoId] = Array.from({ length: 4 }, (_, rowIndex) => {
        const unread = rowIndex === 0
        const row = makeWorktree({
          id: `${repoId}::/wt-${rowIndex}`,
          repoId,
          isUnread: unread,
          creatorProvenance: { kind: 'paired-device', deviceId: 'dev-0' },
          ...owned
        })
        return isHotRepo
          ? row
          : withFlagAndArchiveReads(
              row,
              unread,
              () => {
                unrelatedFlagReads += 1
              },
              () => {
                unrelatedArchiveReads += 1
              }
            )
      })
    }

    const store = createTestStore()
    store.getState().setRuntimeEnvironments([environment('env-0', 'dev-0')])
    store.setState({
      worktreesByRepo,
      hideWorkspacesFromOtherDevices: true,
      worktreeLineageById: {
        [shownChildId]: {
          worktreeId: shownChildId,
          parentWorktreeId: hiddenParentId,
          worktreeInstanceId: 'inst-child',
          parentWorktreeInstanceId: 'inst-parent',
          origin: 'manual',
          capture: { source: 'manual-action', confidence: 'explicit' },
          createdAt: 1
        }
      }
    })

    const select = createUnreadBadgeCountSelector()
    // Initial count: 1 unread per repo + 1 hidden unread parent kept by shownChild.
    const initialCount = select(store.getState())
    expect(initialCount).toBe(repoCount + 1)

    // 1. Raise unread on one visible row in repo-0 via the real writer.
    const beforeRaise = store.getState().worktreesByRepo
    const afterRaise = applyWorktreeUpdates(beforeRaise, 'repo-0::/wt-1', {
      isUnread: true,
      lastActivityAt: 10
    })
    expect(readRecordChanges(afterRaise, beforeRaise)).toMatchObject({
      kind: 'addressed',
      keys: new Set(['repo-0'])
    })
    let bucketKeyReads = 0
    instrumentBucketKeyReads(afterRaise, () => {
      bucketKeyReads += 1
    })
    unrelatedFlagReads = 0
    unrelatedArchiveReads = 0
    store.setState({ worktreesByRepo: afterRaise })
    expect(select(store.getState())).toBe(initialCount + 1)
    expect(bucketKeyReads).toBe(1)
    expect(unrelatedFlagReads).toBe(0)
    expect(unrelatedArchiveReads).toBe(0)

    // 2. Clear unread on that same row.
    const afterClear = applyWorktreeUpdates(store.getState().worktreesByRepo, 'repo-0::/wt-1', {
      isUnread: false
    })
    bucketKeyReads = 0
    instrumentBucketKeyReads(afterClear, () => {
      bucketKeyReads += 1
    })
    unrelatedFlagReads = 0
    unrelatedArchiveReads = 0
    store.setState({ worktreesByRepo: afterClear })
    expect(select(store.getState())).toBe(initialCount)
    expect(bucketKeyReads).toBe(1)
    expect(unrelatedFlagReads).toBe(0)
    expect(unrelatedArchiveReads).toBe(0)

    // 3. Two consecutive addressed writes before one selector read touch only those 2 keys.
    const afterFirst = applyWorktreeUpdates(store.getState().worktreesByRepo, 'repo-0::/wt-2', {
      isUnread: true
    })
    const afterSecond = applyWorktreeUpdates(afterFirst, 'repo-1::/wt-2', { isUnread: true })
    bucketKeyReads = 0
    instrumentBucketKeyReads(afterSecond, () => {
      bucketKeyReads += 1
    })
    unrelatedFlagReads = 0
    unrelatedArchiveReads = 0
    store.setState({ worktreesByRepo: afterSecond })
    expect(select(store.getState())).toBe(initialCount + 2)
    expect(bucketKeyReads).toBe(2)
    expect(unrelatedFlagReads).toBe(0)
    expect(unrelatedArchiveReads).toBe(0)

    // 4. Flipping a retained hidden parent in BOTH directions (while another hidden unread row exists)
    // updates keptParentCount with O(changed keys) and zero unrelated repo/lineage scans.
    const afterParentRead = applyWorktreeUpdates(store.getState().worktreesByRepo, hiddenParentId, {
      isUnread: false
    })
    bucketKeyReads = 0
    instrumentBucketKeyReads(afterParentRead, () => {
      bucketKeyReads += 1
    })
    unrelatedFlagReads = 0
    unrelatedArchiveReads = 0
    store.setState({ worktreesByRepo: afterParentRead })
    expect(select(store.getState())).toBe(initialCount + 1)
    expect(bucketKeyReads).toBe(1)
    expect(unrelatedFlagReads).toBe(0)
    expect(unrelatedArchiveReads).toBe(0)

    const afterParentUnread = applyWorktreeUpdates(
      store.getState().worktreesByRepo,
      hiddenParentId,
      { isUnread: true }
    )
    bucketKeyReads = 0
    instrumentBucketKeyReads(afterParentUnread, () => {
      bucketKeyReads += 1
    })
    unrelatedFlagReads = 0
    unrelatedArchiveReads = 0
    store.setState({ worktreesByRepo: afterParentUnread })
    expect(select(store.getState())).toBe(initialCount + 2)
    expect(bucketKeyReads).toBe(1)
    expect(unrelatedFlagReads).toBe(0)
    expect(unrelatedArchiveReads).toBe(0)

    // 5. Deleting a repo bucket subtracts its unread count accurately.
    const afterDelete = replaceRecordEntries<Worktree[]>(store.getState().worktreesByRepo, [
      ['repo-1', null]
    ])
    store.setState({ worktreesByRepo: afterDelete })
    expect(select(store.getState())).toBe(initialCount)

    // 6. Correctness control: archiving the shown child while the parent is read invalidates the cached
    // lineage graph so raising the parent afterwards does not count it as kept.
    store.setState({
      worktreesByRepo: applyWorktreeUpdates(store.getState().worktreesByRepo, hiddenParentId, {
        isUnread: false
      })
    })
    expect(select(store.getState())).toBe(initialCount - 1)
    store.setState({
      worktreesByRepo: applyWorktreeUpdates(store.getState().worktreesByRepo, shownChildId, {
        isArchived: true
      })
    })
    expect(select(store.getState())).toBe(initialCount - 1)
    store.setState({
      worktreesByRepo: applyWorktreeUpdates(store.getState().worktreesByRepo, hiddenParentId, {
        isUnread: true
      })
    })
    expect(select(store.getState())).toBe(initialCount - 1)

    // 7. Correctness control: an unannotated map replacement still falls back cleanly.
    const unannotated = {
      ...store.getState().worktreesByRepo,
      'repo-0': store.getState().worktreesByRepo['repo-0']!.map((row) => ({
        ...row,
        isUnread: false
      }))
    }
    store.setState({ worktreesByRepo: unannotated })
    expect(select(store.getState())).toBe(initialCount - 3)
  }
)

it('refreshes kept hidden parent counts when ownLineageInstallationId hydrates', () => {
  const store = createTestStore()
  store.getState().setRuntimeEnvironments([environment('env-0', 'dev-0')])
  const remoteInstallId = '11111111-1111-4111-8111-111111111111'
  const desktopInstallId = '22222222-2222-4222-8222-222222222222'
  store.getState().setRuntimeEnvironmentStatus('env-0', {
    status: {
      ...status('env-0'),
      pairedDeviceId: 'dev-0',
      hostDescriptor: { installationId: remoteInstallId }
    },
    checkedAt: (checkedAt += 1)
  })
  const remoteParent = makeWorktree({
    id: 'repo-remote::/wt-parent',
    repoId: 'repo-remote',
    hostId: 'runtime:env-0',
    runtimeOwnerEnvironmentId: 'env-0',
    instanceId: 'inst-remote-parent',
    isUnread: true,
    creatorProvenance: { kind: 'host' }
  })
  const localChild = makeWorktree({
    id: 'repo-local::/wt-child',
    repoId: 'repo-local',
    hostId: 'local',
    instanceId: 'inst-local-child',
    isUnread: false
  })
  const otherLocal = makeWorktree({
    id: 'repo-other::/wt-other',
    repoId: 'repo-other',
    hostId: 'local',
    isUnread: false
  })
  store.setState({
    hideWorkspacesFromOtherDevices: true,
    ownLineageInstallationId: undefined,
    worktreesByRepo: {
      'repo-remote': [remoteParent],
      'repo-local': [localChild],
      'repo-other': [otherLocal]
    },
    crossStoreLineageByStoreKey: {
      '': {
        'worktree:repo-local::/wt-child': {
          childWorkspaceKey: 'worktree:repo-local::/wt-child',
          childInstanceId: 'inst-local-child',
          parent: {
            installationId: remoteInstallId,
            workspaceKey: 'worktree:repo-remote::/wt-parent',
            instanceId: 'inst-remote-parent'
          },
          origin: 'manual',
          capture: { source: 'manual-action', confidence: 'explicit' },
          createdAt: 1
        }
      }
    }
  })

  const select = createUnreadBadgeCountSelector()
  expect(select(store.getState())).toBe(0)

  store.setState({ ownLineageInstallationId: desktopInstallId })
  expect(select(store.getState())).toBe(1)

  store.setState({
    worktreesByRepo: applyWorktreeUpdates(store.getState().worktreesByRepo, otherLocal.id, {
      isUnread: true
    })
  })
  expect(select(store.getState())).toBe(2)
})

it(
  'refreshes kept hidden parent counts on remote installationId hydration, revocation, and folder lineage changes',
  () => {
  const store = createTestStore()
  const remoteInstallId = '11111111-1111-4111-8111-111111111111'
  const desktopInstallId = '22222222-2222-4222-8222-222222222222'
  store.getState().setRuntimeEnvironments([environment('env-0', 'dev-0')])
  store.getState().applyRuntimeHostStatusSnapshot({
    environmentId: 'env-0',
    pairingRevision: 1,
    sequence: 1,
    checkedAt: (checkedAt += 1),
    status: { ...status('env-0'), pairedDeviceId: 'dev-0' },
    verification: 'verified',
    transport: 'ready'
  })
  const remoteParent = makeWorktree({
    id: 'repo-remote::/wt-parent',
    repoId: 'repo-remote',
    hostId: 'runtime:env-0',
    runtimeOwnerEnvironmentId: 'env-0',
    instanceId: 'inst-remote-parent',
    isUnread: true,
    creatorProvenance: { kind: 'host' }
  })
  const localChild = makeWorktree({
    id: 'repo-local::/wt-child',
    repoId: 'repo-local',
    hostId: 'local',
    instanceId: 'inst-local-child',
    isUnread: false
  })
  const localFolder = { ...folder(0), isUnread: false, executionHostId: 'local' as const }
  store.setState({
    hideWorkspacesFromOtherDevices: true,
    ownLineageInstallationId: desktopInstallId,
    worktreesByRepo: {
      'repo-remote': [remoteParent],
      'repo-local': [localChild]
    },
    folderWorkspaces: [localFolder],
    crossStoreLineageByStoreKey: {
      '': {
        'worktree:repo-local::/wt-child': {
          childWorkspaceKey: 'worktree:repo-local::/wt-child',
          childInstanceId: 'inst-local-child',
          parent: {
            installationId: remoteInstallId,
            workspaceKey: 'worktree:repo-remote::/wt-parent',
            instanceId: 'inst-remote-parent'
          },
          origin: 'manual',
          capture: { source: 'manual-action', confidence: 'explicit' },
          createdAt: 1
        }
      }
    }
  })

  const select = createUnreadBadgeCountSelector()
  expect(select(store.getState())).toBe(0)

  // Hydrating remote hostDescriptor.installationId with unchanged pairedDeviceId must update kept count.
  store.getState().applyRuntimeHostStatusSnapshot({
    environmentId: 'env-0',
    pairingRevision: 1,
    sequence: 2,
    checkedAt: (checkedAt += 1),
    status: {
      ...status('env-0'),
      pairedDeviceId: 'dev-0',
      hostDescriptor: { installationId: remoteInstallId }
    },
    verification: 'verified',
    transport: 'ready'
  })
  expect(select(store.getState())).toBe(1)

  // Flipping the remote parent read and unread preserves the hydrated count.
  store.setState({
    worktreesByRepo: applyWorktreeUpdates(store.getState().worktreesByRepo, remoteParent.id, {
      isUnread: false
    })
  })
  expect(select(store.getState())).toBe(0)
  store.setState({
    worktreesByRepo: applyWorktreeUpdates(store.getState().worktreesByRepo, remoteParent.id, {
      isUnread: true
    })
  })
  expect(select(store.getState())).toBe(1)

  // Revoking contact on env-0 drops the kept parent immediately and across subsequent unread flips.
  store.getState().applyRuntimeHostStatusSnapshot({
    environmentId: 'env-0',
    pairingRevision: 1,
    sequence: 3,
    checkedAt: (checkedAt += 1),
    status: null,
    verification: 'blocked',
    blockedReason: 'access-revoked',
    transport: 'disconnected'
  })
  expect(select(store.getState())).toBe(0)
  store.setState({
    worktreesByRepo: applyWorktreeUpdates(store.getState().worktreesByRepo, remoteParent.id, {
      isUnread: false
    })
  })
  store.setState({
    worktreesByRepo: applyWorktreeUpdates(store.getState().worktreesByRepo, remoteParent.id, {
      isUnread: true
    })
  })
  expect(select(store.getState())).toBe(0)

  // Now test folder-parented hidden unread worktree invalidation (archive, ownership, removal).
  const remoteFolderParent = makeWorktree({
    id: 'repo-remote::/wt-folder-parent',
    repoId: 'repo-remote',
    hostId: 'runtime:env-0',
    runtimeOwnerEnvironmentId: 'env-0',
    instanceId: 'inst-folder-parent',
    isUnread: true,
    creatorProvenance: { kind: 'host' }
  })
  store.getState().applyRuntimeHostStatusSnapshot({
    environmentId: 'env-0',
    pairingRevision: 1,
    sequence: 4,
    checkedAt: (checkedAt += 1),
    status: {
      ...status('env-0'),
      pairedDeviceId: 'dev-0',
      hostDescriptor: { installationId: remoteInstallId }
    },
    verification: 'verified',
    transport: 'ready'
  })
  store.setState({
    worktreesByRepo: {
      'repo-remote': [remoteFolderParent]
    },
    crossStoreLineageByStoreKey: {
      '': {
        [folderWorkspaceKey(localFolder.id)]: {
          childWorkspaceKey: folderWorkspaceKey(localFolder.id),
          childInstanceId: localFolder.id,
          parent: {
            installationId: remoteInstallId,
            workspaceKey: 'worktree:repo-remote::/wt-folder-parent',
            instanceId: 'inst-folder-parent'
          },
          origin: 'manual',
          capture: { source: 'manual-action', confidence: 'explicit' },
          createdAt: 1
        }
      }
    }
  })
  expect(select(store.getState())).toBe(1)

  // Archiving the keeping folder drops the parent even after subsequent parent unread flips.
  store.setState({ folderWorkspaces: [{ ...localFolder, isArchived: true }] })
  expect(select(store.getState())).toBe(0)
  store.setState({
    worktreesByRepo: applyWorktreeUpdates(
      store.getState().worktreesByRepo,
      remoteFolderParent.id,
      { isUnread: false }
    )
  })
  store.setState({
    worktreesByRepo: applyWorktreeUpdates(
      store.getState().worktreesByRepo,
      remoteFolderParent.id,
      { isUnread: true }
    )
  })
  expect(select(store.getState())).toBe(0)

  // Unarchiving restores it; changing ownership to another device hides it.
  store.setState({ folderWorkspaces: [localFolder] })
  expect(select(store.getState())).toBe(1)
  store.setState({
    folderWorkspaces: [
      { ...localFolder, creatorProvenance: { kind: 'paired-device', deviceId: 'other-device' } }
    ]
  })
  expect(select(store.getState())).toBe(0)

  // Restoring and then removing the folder drops the kept parent across subsequent unread flips.
  store.setState({ folderWorkspaces: [localFolder] })
  expect(select(store.getState())).toBe(1)
  store.setState({ folderWorkspaces: [] })
  expect(select(store.getState())).toBe(0)
  store.setState({
    worktreesByRepo: applyWorktreeUpdates(
      store.getState().worktreesByRepo,
      remoteFolderParent.id,
      { isUnread: false }
    )
  })
  store.setState({
    worktreesByRepo: applyWorktreeUpdates(
      store.getState().worktreesByRepo,
      remoteFolderParent.id,
      { isUnread: true }
    )
  })
  expect(select(store.getState())).toBe(0)
})
