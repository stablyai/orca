import { type createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { worktreeWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { PreloadWindowKind } from '../../../../../shared/window-ownership/window-identity-arguments'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'

export const SSH_HOSTS: readonly ExecutionHostId[] = [
  toSshExecutionHostId('ssh-1'),
  toSshExecutionHostId('ssh-2'),
  toSshExecutionHostId('ssh-3'),
  toSshExecutionHostId('ssh-4'),
  toSshExecutionHostId('ssh-5')
]
export const RUNTIME_HOSTS: readonly ExecutionHostId[] = [
  toRuntimeExecutionHostId('rt-1'),
  toRuntimeExecutionHostId('rt-2')
]
export const ALL_HOSTS: readonly ExecutionHostId[] = [
  LOCAL_EXECUTION_HOST_ID,
  ...SSH_HOSTS,
  ...RUNTIME_HOSTS
]

type WindowIdentity = { windowKey: string; windowKind: PreloadWindowKind }

export function setWindowOwnership(identity: WindowIdentity | null): void {
  if (!identity) {
    Reflect.deleteProperty(globalThis, 'window')
    return
  }
  Reflect.set(globalThis, 'window', { api: { ownership: identity } })
}

export function seedMultiPartitionFleet(
  store: ReturnType<typeof createTestStore>,
  worktreesPerHost: number,
  ownedWorktreeIds?: ReadonlySet<string>
) {
  const repos = ALL_HOSTS.map((hostId, index) => ({
    ...TEST_REPO,
    id: `repo-${index}`,
    path: `/repo-${index}`,
    executionHostId: hostId,
    connectionId: hostId.startsWith('ssh:') ? hostId.slice('ssh:'.length) : null
  }))
  const worktreesByRepo: Record<string, ReturnType<typeof makeWorktree>[]> = {}
  const sampleWorktreeByHost = new Map<ExecutionHostId, string[]>()
  const tabsByWorktree: ReturnType<typeof store.getState>['tabsByWorktree'] = {}
  const unifiedTabsByWorktree: ReturnType<typeof store.getState>['unifiedTabsByWorktree'] = {}
  const groupsByWorktree: ReturnType<typeof store.getState>['groupsByWorktree'] = {}
  const layoutByWorktree: ReturnType<typeof store.getState>['layoutByWorktree'] = {}
  const activeGroupIdByWorktree: ReturnType<typeof store.getState>['activeGroupIdByWorktree'] = {}
  const activeTabIdByWorktree: ReturnType<typeof store.getState>['activeTabIdByWorktree'] = {}
  const terminalLayoutsByTabId: ReturnType<typeof store.getState>['terminalLayoutsByTabId'] = {}

  for (const [hostIndex, hostId] of ALL_HOSTS.entries()) {
    const repo = repos[hostIndex]!
    const worktrees: ReturnType<typeof makeWorktree>[] = []
    const samples: string[] = []
    for (let i = 0; i < worktreesPerHost; i += 1) {
      const id = `${repo.id}::/wt-${hostIndex}-${i}`
      worktrees.push(makeWorktree({ id, repoId: repo.id, path: `/wt-${hostIndex}-${i}` }))
      if (i < 3) {
        samples.push(id)
      }
      if (ownedWorktreeIds && !ownedWorktreeIds.has(id)) {
        continue
      }
      const tabA = `tab-${hostIndex}-${i}-a`
      const tabB = `tab-${hostIndex}-${i}-b`
      const groupId = `group-${hostIndex}-${i}`
      tabsByWorktree[id] = [
        makeTab({ id: tabA, worktreeId: id, title: `Terminal A ${i}`, sortOrder: 0, createdAt: 1 }),
        makeTab({ id: tabB, worktreeId: id, title: `Terminal B ${i}`, sortOrder: 1, createdAt: 2 })
      ]
      unifiedTabsByWorktree[id] = [
        [tabA, `Terminal A ${i}`, 0],
        [tabB, `Terminal B ${i}`, 1]
      ].map(([tabId, label, sortOrder]) => ({
        id: String(tabId),
        entityId: String(tabId),
        groupId,
        worktreeId: id,
        contentType: 'terminal',
        label: String(label),
        customLabel: null,
        color: null,
        sortOrder: Number(sortOrder),
        createdAt: Number(sortOrder) + 1,
        lastFocusedAt: (Number(sortOrder) + 1) * 10
      }))
      groupsByWorktree[id] = [
        {
          id: groupId,
          worktreeId: id,
          activeTabId: tabA,
          tabOrder: [tabA, tabB],
          recentTabIds: [tabA, tabB]
        }
      ]
      layoutByWorktree[id] = { type: 'leaf', groupId }
      activeGroupIdByWorktree[id] = groupId
      activeTabIdByWorktree[id] = tabA
      for (const tabId of [tabA, tabB]) {
        terminalLayoutsByTabId[tabId] = {
          root: { type: 'leaf', leafId: `leaf-${tabId}` },
          activeLeafId: `leaf-${tabId}`,
          expandedLeafId: null,
          ptyIdsByLeafId: {}
        }
      }
    }
    worktreesByRepo[repo.id] = worktrees
    sampleWorktreeByHost.set(hostId, samples)
  }

  const firstLocal = sampleWorktreeByHost.get(LOCAL_EXECUTION_HOST_ID)![0]!
  seedStore(store, {
    repos,
    worktreesByRepo,
    activeRepoId: repos[0]!.id,
    activeWorktreeId: firstLocal,
    activeWorkspaceKey: worktreeWorkspaceKey(firstLocal),
    activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
    activeTabId: 'tab-0-0-a',
    tabsByWorktree,
    unifiedTabsByWorktree,
    groupsByWorktree,
    layoutByWorktree,
    activeGroupIdByWorktree,
    activeTabIdByWorktree,
    terminalLayoutsByTabId,
    hydratedRuntimeSessionHostIds: [...RUNTIME_HOSTS],
    workspaceSessionReady: true,
    hydrationSucceeded: true
  })

  return { repos, sampleWorktreeByHost }
}

export function seedMainPartitionsFromStore(
  store: ReturnType<typeof createTestStore>,
  partitions: Map<ExecutionHostId, WorkspaceSessionState>,
  hosts: readonly ExecutionHostId[]
): void {
  const s = store.getState()
  for (const [hostIndex, hostId] of hosts.entries()) {
    const prefix = `repo-${hostIndex}::`
    const filterMap = <T>(record: Record<string, T>) =>
      Object.fromEntries(Object.entries(record).filter(([k]) => k.startsWith(prefix)))
    const hostTabs = filterMap(s.tabsByWorktree)
    const hostTabIds = new Set(Object.values(hostTabs).flatMap((tabs) => tabs.map((t) => t.id)))
    partitions.set(hostId, {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: structuredClone(hostTabs),
      unifiedTabs: structuredClone(filterMap(s.unifiedTabsByWorktree)),
      tabGroups: structuredClone(filterMap(s.groupsByWorktree)),
      tabGroupLayouts: structuredClone(filterMap(s.layoutByWorktree)),
      activeGroupIdByWorktree: structuredClone(filterMap(s.activeGroupIdByWorktree)),
      activeTabIdByWorktree: structuredClone(filterMap(s.activeTabIdByWorktree)),
      terminalLayoutsByTabId: structuredClone(
        Object.fromEntries(
          Object.entries(s.terminalLayoutsByTabId).filter(([id]) => hostTabIds.has(id))
        )
      )
    })
  }
}
