import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DashboardSnapshot } from '#shared/agent-status/presentation/dashboard-snapshot'
import type { RepoIcon } from '#shared/repository/appearance/repo-icon'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { useAppStore } from '@/store'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import {
  buildDashboardSnapshot,
  type DashboardSnapshotInput
} from '../snapshot/build-dashboard-snapshot'
import {
  createDashboardSnapshotReuse,
  resetDashboardSnapshotReuse
} from '../snapshot/dashboard-snapshot-reuse'
import { startDashboardPopoutBridge } from './useDashboardPopoutBridge'

const NOW = 1_767_225_600_000
const REPO_ICON: RepoIcon = { type: 'emoji', emoji: '🚀' }
const REPO = { ...TEST_REPO, repoIcon: REPO_ICON }
const PANE_1 = makePaneKey('tab-1', '11111111-1111-4111-8111-111111111111')
const PANE_2 = makePaneKey('tab-2', '22222222-2222-4222-8222-222222222222')
const EXPECTED_WT1_CARD = {
  paneKey: PANE_1,
  worktreeId: 'wt-1',
  repoName: 'Repo 1',
  worktreeName: 'feature',
  bucket: 'working'
}

const INITIAL_STATE = useAppStore.getInitialState()

function seedWorkspace(
  worktreeId: string,
  displayName: string,
  tabId: string,
  paneKey: string,
  agentState: 'working' | 'waiting'
): void {
  useAppStore.setState({
    ...INITIAL_STATE,
    repos: [REPO],
    worktreesByRepo: {
      [REPO.id]: [makeWorktree({ id: worktreeId, repoId: REPO.id, displayName })]
    },
    tabsByWorktree: {
      [worktreeId]: [makeTab({ id: tabId, worktreeId, createdAt: NOW })]
    }
  })
  useAppStore
    .getState()
    .setAgentStatus(
      paneKey,
      { state: agentState, agentType: 'claude', prompt: 'run check' },
      undefined,
      { updatedAt: NOW, stateStartedAt: NOW },
      { worktreeId, tabId }
    )
}

function installDashboardApi(getPopoutOpen = () => Promise.resolve(false)) {
  const published: DashboardSnapshot[] = []
  let onOpenChanged: ((open: boolean) => void) | null = null
  let onSnapshotRequested: (() => void) | null = null
  let openUnsubscribed = false
  let requestUnsubscribed = false

  vi.stubGlobal('window', {
    api: {
      dashboard: {
        publishSnapshot: (snapshot: DashboardSnapshot) => {
          published.push(snapshot)
          return Promise.resolve()
        },
        getPopoutOpen,
        onPopoutOpenChanged: (cb: (open: boolean) => void) => {
          onOpenChanged = cb
          return () => {
            openUnsubscribed = true
            onOpenChanged = null
          }
        },
        onSnapshotRequested: (cb: () => void) => {
          onSnapshotRequested = cb
          return () => {
            requestUnsubscribed = true
            onSnapshotRequested = null
          }
        }
      }
    }
  })

  return {
    published,
    emitOpenChanged: (open: boolean) => onOpenChanged?.(open),
    emitSnapshotRequested: () => onSnapshotRequested?.(),
    isUnsubscribed: () => openUnsubscribed && requestUnsubscribed
  }
}

describe('dashboard pop-out bridge cache eviction', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    useAppStore.setState(INITIAL_STATE)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    useAppStore.setState(INITIAL_STATE)
  })

  it('clears all retained snapshot reuse state and re-warms on the next build', () => {
    seedWorkspace('wt-1', 'feature', 'tab-1', PANE_1, 'working')
    const input: DashboardSnapshotInput = {
      ...useAppStore.getState(),
      chatNames: new Map()
    }
    const reuse = createDashboardSnapshotReuse()

    const first = buildDashboardSnapshot(input, NOW, { reuse })
    expect(reuse.inputs.length).toBeGreaterThan(0)
    expect(reuse.projection).toBe(input.agentStatusByPaneKey.projection)
    expect({
      activeWorktrees: reuse.activeWorktrees.length,
      workspaces: reuse.workspaces.size,
      workspacesById: reuse.workspacesById.size,
      owners: reuse.owners.size,
      shownTabTitles: reuse.shownTabTitles.size,
      hasFilterOptions: reuse.filterOptions !== undefined,
      snapshot: reuse.snapshot
    }).toEqual({
      activeWorktrees: 1,
      workspaces: 1,
      workspacesById: 1,
      owners: 1,
      shownTabTitles: 1,
      hasFilterOptions: true,
      snapshot: first
    })

    resetDashboardSnapshotReuse(reuse)
    expect({
      inputs: reuse.inputs,
      projection: reuse.projection,
      cursor: reuse.cursor,
      activeWorktrees: reuse.activeWorktrees,
      workspaces: reuse.workspaces.size,
      workspacesById: reuse.workspacesById.size,
      owners: reuse.owners.size,
      shownTabTitles: reuse.shownTabTitles.size,
      filterOptions: reuse.filterOptions,
      snapshot: reuse.snapshot
    }).toEqual({
      inputs: [],
      projection: undefined,
      cursor: 0,
      activeWorktrees: [],
      workspaces: 0,
      workspacesById: 0,
      owners: 0,
      shownTabTitles: 0,
      filterOptions: undefined,
      snapshot: undefined
    })

    const rebuilt = buildDashboardSnapshot(input, NOW + 1, { reuse })
    expect(rebuilt.cards[0]).not.toBe(first.cards[0])
    expect(rebuilt.cards[0]).toMatchObject(EXPECTED_WT1_CARD)
    expect(buildDashboardSnapshot(input, NOW + 2, { reuse }).cards[0]).toBe(rebuilt.cards[0])
  })

  it('evicts cached rows on pop-out close and re-hydrates cleanly on reopen', () => {
    seedWorkspace('wt-1', 'feature', 'tab-1', PANE_1, 'working')
    const api = installDashboardApi()
    const stop = startDashboardPopoutBridge()
    try {
      api.emitOpenChanged(true)
      expect(api.published).toHaveLength(1)
      const firstOpen = api.published[0]
      expect(firstOpen.cards[0]).toMatchObject(EXPECTED_WT1_CARD)
      expect(firstOpen.repoIconsByRepoId).toEqual({ [REPO.id]: REPO_ICON })

      api.emitSnapshotRequested()
      expect(api.published).toHaveLength(2)
      expect(api.published[1].cards[0]).toBe(firstOpen.cards[0])

      // Closing evicts reuse state; reopening builds fresh objects instead of returning pre-close ones.
      api.emitOpenChanged(false)
      api.emitOpenChanged(true)
      expect(api.published).toHaveLength(3)
      const reopened = api.published[2]
      expect(reopened.cards[0]).not.toBe(firstOpen.cards[0])
      expect(reopened.workspaces).not.toBe(firstOpen.workspaces)
      expect(reopened.filterOptions).not.toBe(firstOpen.filterOptions)
      expect(reopened.cards[0]).toMatchObject(EXPECTED_WT1_CARD)
      expect(reopened.repoIconsByRepoId).toEqual({ [REPO.id]: REPO_ICON })

      // Reopening re-warms the reuse cache for subsequent live requests.
      api.emitSnapshotRequested()
      expect(api.published).toHaveLength(4)
      expect(api.published[3].cards[0]).toBe(reopened.cards[0])

      // Store writes while closed publish nothing; reopening reflects current state and resumes icon omission.
      api.emitOpenChanged(false)
      seedWorkspace('wt-2', 'hotfix', 'tab-2', PANE_2, 'waiting')
      vi.advanceTimersByTime(500)
      expect(api.published).toHaveLength(4)

      api.emitOpenChanged(true)
      expect(api.published).toHaveLength(5)
      const afterMutation = api.published[4]
      expect(afterMutation.cards).toHaveLength(1)
      expect(afterMutation.cards[0]).toMatchObject({
        paneKey: PANE_2,
        worktreeId: 'wt-2',
        repoName: 'Repo 1',
        worktreeName: 'hotfix',
        bucket: 'attention'
      })
      expect(afterMutation.repoIconsByRepoId).toEqual({ [REPO.id]: REPO_ICON })

      vi.advanceTimersByTime(300)
      useAppStore.setState({ activeWorktreeId: 'wt-2' })
      expect(api.published).toHaveLength(6)
      expect(api.published[5].repoIconsByRepoId).toBeUndefined()
    } finally {
      stop()
    }
  })

  it('clears listeners and timers on unmount and ignores stale open probes', async () => {
    seedWorkspace('wt-1', 'feature', 'tab-1', PANE_1, 'working')
    const initialProbe = Promise.withResolvers<boolean>()
    const api = installDashboardApi(() => initialProbe.promise)
    const stop = startDashboardPopoutBridge()

    api.emitOpenChanged(true)
    expect(api.published).toHaveLength(1)
    // Store write inside the throttle window arms the trailing timer.
    useAppStore.setState({ activeWorktreeId: 'wt-1' })
    expect(api.published).toHaveLength(1)

    stop()
    expect(api.isUnsubscribed()).toBe(true)

    vi.advanceTimersByTime(500)
    useAppStore.setState({ activeWorktreeId: 'wt-other' })
    api.emitOpenChanged(true)
    api.emitSnapshotRequested()
    initialProbe.resolve(true)
    await Promise.resolve()
    expect(api.published).toHaveLength(1)

    // A close event before getPopoutOpen resolves must not be overturned by a stale true reply.
    const staleProbe = Promise.withResolvers<boolean>()
    const secondApi = installDashboardApi(() => staleProbe.promise)
    const stopSecond = startDashboardPopoutBridge()
    try {
      secondApi.emitOpenChanged(false)
      staleProbe.resolve(true)
      await Promise.resolve()
      expect(secondApi.published).toHaveLength(0)
    } finally {
      stopSecond()
    }
  })
})
