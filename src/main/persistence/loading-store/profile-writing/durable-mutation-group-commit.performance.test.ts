// Perf contract: every main-owned layout command ran through runDurableMutation as its own
// disk commit, turning a burst of 1,500 layout commands on a 3,925-worktree / 366-repo /
// 8-partition profile into 1,500 sequential SQLite writes instead of a handful of bounded
// group-commit writes (scale-audit R1, #59746/#59749).

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { buildProfileStateCutoverFixture } from '../../profile-state-cutover-fixture'
import { ProfileStateSqliteAuthority } from '../../profile-state/profile-state-sqlite-authority'
import { Store } from '../store'
import { DelayedAuthority } from './profile-state-delayed-authority-fixture'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const NOW = 1_700_000_000_000
const TOTAL_REPOS = 366
const TOTAL_WORKTREES = 3_925
const TOTAL_PARTITIONS = 8
const BURST_COMMANDS = 1_500

let appDir = ''
let storeDir = ''
let activeStore: Store | null = null

afterEach(async () => {
  vi.useRealTimers()
  if (activeStore) {
    await activeStore.freezeWritesAsync()
    activeStore = null
  }
  if (storeDir) {
    rmSync(storeDir, { recursive: true, force: true })
    storeDir = ''
  }
  if (appDir) {
    rmSync(appDir, { recursive: true, force: true })
    appDir = ''
  }
})

function buildLargeScaleProfileState(directory: string) {
  const partitions: ExecutionHostId[] = [
    LOCAL_EXECUTION_HOST_ID,
    ...Array.from({ length: TOTAL_PARTITIONS - 1 }, (_, i) =>
      toSshExecutionHostId(`remote-host-${i + 1}`)
    )
  ]

  const repos: Repo[] = []
  for (let r = 0; r < TOTAL_REPOS; r++) {
    const partitionIndex = r % TOTAL_PARTITIONS
    const connectionId = partitionIndex === 0 ? null : `remote-host-${partitionIndex}`
    repos.push({
      id: `repo-${r}`,
      path: `/tmp/repos/repo-${r}`,
      displayName: `repo-${r}`,
      badgeColor: '#3b82f6',
      addedAt: NOW,
      ...(connectionId ? { connectionId } : {})
    })
  }

  const sessions = new Map<
    ExecutionHostId,
    WorkspaceSessionState & {
      tabGroups: NonNullable<WorkspaceSessionState['tabGroups']>
      unifiedTabs: NonNullable<WorkspaceSessionState['unifiedTabs']>
    }
  >(
    partitions.map((hostId) => [
      hostId,
      {
        ...getDefaultWorkspaceSession(),
        tabGroups: {},
        unifiedTabs: {}
      }
    ])
  )
  const seededTargets: { hostId: ExecutionHostId; workspace: string; tabId: string }[] = []

  for (let w = 0; w < TOTAL_WORKTREES; w++) {
    const repoIndex = w % TOTAL_REPOS
    const partitionIndex = repoIndex % TOTAL_PARTITIONS
    const hostId = partitions[partitionIndex]!
    const session = sessions.get(hostId)!
    const workspace = `repo-${repoIndex}::/tmp/repos/repo-${repoIndex}/wt-${w}`
    const tabId = `tab-${w}`
    const groupId = `group-${w}`
    const leafId = `${(w + 1).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`

    session.tabsByWorktree[workspace] = [
      {
        id: tabId,
        worktreeId: workspace,
        ptyId: null,
        title: 'Terminal 1',
        defaultTitle: 'Terminal 1',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: NOW
      }
    ]
    session.tabGroups[workspace] = [
      {
        id: groupId,
        worktreeId: workspace,
        activeTabId: tabId,
        tabOrder: [tabId]
      }
    ]
    session.unifiedTabs[workspace] = [
      {
        id: tabId,
        entityId: tabId,
        groupId,
        worktreeId: workspace,
        contentType: 'terminal',
        label: 'Terminal 1',
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: NOW,
        executionHostId: hostId
      }
    ]
    session.terminalLayoutsByTabId[tabId] = {
      root: { type: 'leaf', leafId },
      activeLeafId: leafId,
      expandedLeafId: null,
      ptyIdsByLeafId: {}
    }
    seededTargets.push({ hostId, workspace, tabId })
  }

  const workspaceSessionsByHostId: Record<string, WorkspaceSessionState> = {}
  for (const hostId of partitions.slice(1)) {
    workspaceSessionsByHostId[hostId] = sessions.get(hostId)!
  }

  const base = buildProfileStateCutoverFixture(directory)
  return {
    seededTargets,
    state: {
      ...base,
      repos,
      workspaceSession: sessions.get(LOCAL_EXECUTION_HOST_ID)!,
      workspaceSessionsByHostId
    }
  }
}

it('commits a 1,500-command burst at 3,925 worktrees / 366 repos / 8 partitions in 24 writes instead of 1,500', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance'] })
  vi.setSystemTime(NOW)
  appDir = mkdtempSync(join(tmpdir(), 'orca-group-commit-perf-app-'))
  storeDir = mkdtempSync(join(tmpdir(), 'orca-group-commit-perf-store-'))
  installFakeAppEnvironment({ getPath: () => appDir })

  const dbPath = join(storeDir, 'profile-state.db')
  const inner = new ProfileStateSqliteAuthority(dbPath, 'group-commit-perf')
  const { state, seededTargets } = buildLargeScaleProfileState(storeDir)
  inner.writeSerializedState(Buffer.from(JSON.stringify(state)))

  const authority = new DelayedAuthority(inner)
  const store = new Store({
    dataFile: join(storeDir, 'orca-data.json'),
    profileStateAuthority: authority
  })
  activeStore = store
  await store.flushPendingOrThrowAsync()
  authority.captures.length = 0

  const burst: { hostId: ExecutionHostId; command: LayoutCommand }[] = []
  for (let i = 0; i < BURST_COMMANDS; i++) {
    const target = seededTargets[i % seededTargets.length]!
    if (i % 3 === 0) {
      burst.push({
        hostId: target.hostId,
        command: {
          type: 'renameTab',
          workspace: target.workspace,
          tabId: target.tabId,
          kind: 'custom',
          title: `renamed-${i}`
        }
      })
    } else if (i % 3 === 1) {
      burst.push({
        hostId: target.hostId,
        command: {
          type: 'setTabProps',
          workspace: target.workspace,
          tabId: target.tabId,
          isPinned: true
        }
      })
    } else {
      burst.push({
        hostId: target.hostId,
        command: {
          type: 'openAgentSessionTab',
          workspace: target.workspace,
          tabId: `burst-chat-${i}`,
          sessionId: `burst-session-${i}`,
          agent: 'claude'
        }
      })
    }
  }

  // Burst 1: all 1,500 commands dispatched together (bounded to ceil(1500 / 64) = 24 writes).
  const outcomes = await Promise.all(
    burst.map(({ hostId, command }) => store.applyLayoutCommand(command, [hostId]))
  )
  expect(outcomes.every((outcome) => outcome.ok)).toBe(true)
  expect(authority.captures).toHaveLength(24)

  // Burst 2: commands arriving while a disk write is already in flight coalesce behind it
  // (1 in-flight write + ceil(1499 / 64) = 25 writes total).
  authority.captures.length = 0
  const gate = authority.pause()
  const first = store.applyLayoutCommand(
    {
      type: 'renameTab',
      workspace: seededTargets[0]!.workspace,
      tabId: seededTargets[0]!.tabId,
      kind: 'custom',
      title: 'inflight-0'
    },
    [seededTargets[0]!.hostId]
  )
  await gate.started.promise
  const rest = Array.from({ length: BURST_COMMANDS - 1 }, (_, index) => {
    const target = seededTargets[(index + 1) % seededTargets.length]!
    return store.applyLayoutCommand(
      {
        type: 'renameTab',
        workspace: target.workspace,
        tabId: target.tabId,
        kind: 'custom',
        title: `inflight-${index + 1}`
      },
      [target.hostId]
    )
  })
  gate.finish.resolve()
  const inflightOutcomes = await Promise.all([first, ...rest])
  expect(inflightOutcomes.every((outcome) => outcome.ok)).toBe(true)
  expect(authority.captures).toHaveLength(25)
})
