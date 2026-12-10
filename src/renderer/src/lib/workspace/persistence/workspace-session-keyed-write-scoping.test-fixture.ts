import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { seedStore, type createTestStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeTabGroup, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { worktreeWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

export type FixtureHost = {
  hostId: ExecutionHostId
  repoId: string
  connectionId: string | null
  worktreeIds: string[]
}

export function makeSleepingRecord(
  paneKey: string,
  worktreeId: string,
  updatedAt: number
): SleepingAgentSessionRecord {
  return {
    paneKey,
    worktreeId,
    agent: 'claude',
    providerSession: { key: 'session_id', id: `session-${paneKey}` },
    prompt: 'fix the build',
    state: 'working',
    capturedAt: 1_700_000_000_000,
    updatedAt,
    origin: 'live'
  }
}

export function seedMultiHostStore(store: ReturnType<typeof createTestStore>): FixtureHost[] {
  const hosts: FixtureHost[] = [
    {
      hostId: LOCAL_EXECUTION_HOST_ID,
      repoId: 'repo-local',
      connectionId: null,
      worktreeIds: ['repo-local::/wt-0', 'repo-local::/wt-1']
    },
    {
      hostId: 'ssh:target-1',
      repoId: 'repo-ssh-1',
      connectionId: 'target-1',
      worktreeIds: ['repo-ssh-1::/wt-0', 'repo-ssh-1::/wt-1']
    },
    {
      hostId: 'ssh:target-2',
      repoId: 'repo-ssh-2',
      connectionId: 'target-2',
      worktreeIds: ['repo-ssh-2::/wt-0']
    },
    {
      hostId: 'runtime:env-1',
      repoId: 'repo-rt',
      connectionId: null,
      worktreeIds: ['repo-rt::/wt-0']
    }
  ]

  const repos = hosts.map((host) => ({
    ...TEST_REPO,
    id: host.repoId,
    connectionId: host.connectionId,
    executionHostId: host.hostId
  }))
  const worktreesByRepo: ReturnType<typeof store.getState>['worktreesByRepo'] = {}
  const tabsByWorktree: ReturnType<typeof store.getState>['tabsByWorktree'] = {}
  const unifiedTabsByWorktree: ReturnType<typeof store.getState>['unifiedTabsByWorktree'] = {}
  const groupsByWorktree: ReturnType<typeof store.getState>['groupsByWorktree'] = {}
  const layoutByWorktree: ReturnType<typeof store.getState>['layoutByWorktree'] = {}
  const activeGroupIdByWorktree: ReturnType<typeof store.getState>['activeGroupIdByWorktree'] = {}
  const activeTabIdByWorktree: ReturnType<typeof store.getState>['activeTabIdByWorktree'] = {}
  const activeTabTypeByWorktree: ReturnType<typeof store.getState>['activeTabTypeByWorktree'] = {}
  const terminalLayoutsByTabId: ReturnType<typeof store.getState>['terminalLayoutsByTabId'] = {}
  const ptyIdsByTabId: ReturnType<typeof store.getState>['ptyIdsByTabId'] = {}
  const lastKnownRelayPtyIdByTabId: ReturnType<
    typeof store.getState
  >['lastKnownRelayPtyIdByTabId'] = {}
  const lastVisitedAtByWorktreeId: ReturnType<typeof store.getState>['lastVisitedAtByWorktreeId'] =
    {}
  const sleepingAgentSessionsByPaneKey: Record<string, SleepingAgentSessionRecord> = {}

  let counter = 0
  for (const host of hosts) {
    worktreesByRepo[host.repoId] = host.worktreeIds.map((id, idx) =>
      makeWorktree({
        id,
        repoId: host.repoId,
        path: `/wt-${idx}`,
        ...(host.hostId !== LOCAL_EXECUTION_HOST_ID ? { hostId: host.hostId } : {})
      })
    )
    for (const wtId of host.worktreeIds) {
      counter += 1
      const tabId = `tab-init-${counter}`
      const leafId = `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`
      const grpId = `grp-init-${counter}`
      const ptyId = host.hostId === LOCAL_EXECUTION_HOST_ID ? `pty-init-${counter}` : null
      tabsByWorktree[wtId] = [
        makeTab({ id: tabId, worktreeId: wtId, ptyId, title: `T-${counter}` })
      ]
      // An unstaged browser tab must not force the unified keyed write whole.
      const browserTabId = counter === 1 ? 'tab-browser-seed' : null
      unifiedTabsByWorktree[wtId] = [
        makeUnifiedTab({
          id: tabId,
          entityId: tabId,
          worktreeId: wtId,
          groupId: grpId,
          label: `T-${counter}`,
          lastFocusedAt: 1_700_000_000_000 + counter
        }),
        ...(browserTabId
          ? [
              makeUnifiedTab({
                id: browserTabId,
                entityId: 'browser-workspace-seed',
                contentType: 'browser',
                worktreeId: wtId,
                groupId: grpId,
                label: 'Docs',
                sortOrder: 1
              })
            ]
          : [])
      ]
      groupsByWorktree[wtId] = [
        makeTabGroup({
          id: grpId,
          worktreeId: wtId,
          tabOrder: browserTabId ? [tabId, browserTabId] : [tabId],
          activeTabId: tabId,
          recentTabIds: [tabId]
        })
      ]
      layoutByWorktree[wtId] = { type: 'leaf', groupId: grpId }
      activeGroupIdByWorktree[wtId] = grpId
      activeTabIdByWorktree[wtId] = tabId
      activeTabTypeByWorktree[wtId] = 'terminal'
      terminalLayoutsByTabId[tabId] = {
        root: { type: 'leaf', leafId },
        activeLeafId: leafId,
        expandedLeafId: null,
        ptyIdsByLeafId: ptyId ? { [leafId]: ptyId } : {}
      }
      if (ptyId) {
        ptyIdsByTabId[tabId] = [ptyId]
        lastKnownRelayPtyIdByTabId[tabId] = ptyId
      }
      const paneKey = `${tabId}:${leafId}`
      sleepingAgentSessionsByPaneKey[paneKey] = makeSleepingRecord(paneKey, wtId, 1_700_000_000_000)
      // ssh:target-2 starts with no visit history, so its first visit has no acknowledged record.
      if (host.hostId !== 'ssh:target-2') {
        const visitKey = host.hostId === LOCAL_EXECUTION_HOST_ID ? wtId : `${host.hostId}|${wtId}`
        lastVisitedAtByWorktreeId[visitKey] = 1_700_000_000_000 + counter
      }
    }
  }

  seedStore(store, {
    repos,
    worktreesByRepo,
    activeRepoId: hosts[0]!.repoId,
    activeWorktreeId: hosts[0]!.worktreeIds[0]!,
    activeWorkspaceKey: worktreeWorkspaceKey(hosts[0]!.worktreeIds[0]!),
    activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
    activeTabId: 'tab-init-1',
    tabsByWorktree,
    unifiedTabsByWorktree,
    groupsByWorktree,
    layoutByWorktree,
    activeGroupIdByWorktree,
    activeTabIdByWorktree,
    activeTabTypeByWorktree,
    terminalLayoutsByTabId,
    ptyIdsByTabId,
    lastKnownRelayPtyIdByTabId,
    lastVisitedAtByWorktreeId,
    sleepingAgentSessionsByPaneKey,
    hydratedRuntimeSessionHostIds: ['runtime:env-1'],
    sshConnectionStates: new Map([
      ['target-1', { targetId: 'target-1', status: 'connected', error: null, reconnectAttempt: 0 }],
      [
        'target-2',
        { targetId: 'target-2', status: 'disconnected', error: null, reconnectAttempt: 0 }
      ]
    ]),
    workspaceSessionReady: true,
    hydrationSucceeded: true
  })

  return hosts
}
