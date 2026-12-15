import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  makeSnapshot,
  ENV,
  WT,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'
import { createWebSessionTabsSnapshotPatch } from '../snapshots/snapshot-api'
import { applyWebSessionTabsStorePatch } from '../snapshots/store-patch'
import { decideWebSessionTabsSnapshot } from '../tracking/tracking-decisions'

const OTHER_WORKTREE = `${WT}-other`
const CHAT_TAB_ID = 'agent-session:sess-1'

function setup(): void {
  resetWebSessionTabsSyncTestState()
  useAppStore.setState(
    {
      ...useAppStore.getInitialState(),
      repos: [{ id: 'repo', path: '/repo', displayName: 'repo', badgeColor: '', addedAt: 0 }],
      worktreesByRepo: {
        repo: [
          makeWorktree({ id: WT, repoId: 'repo', hostId: toRuntimeExecutionHostId(ENV) }),
          makeWorktree({
            id: OTHER_WORKTREE,
            repoId: 'repo',
            hostId: toRuntimeExecutionHostId(ENV)
          })
        ]
      }
    },
    true
  )
  useAppStore.getState().setActiveWorktree(OTHER_WORKTREE, toRuntimeExecutionHostId(ENV), {
    skipActivationSpawn: true
  })
}

function snapshot(navigationIntent?: 'follow'): RuntimeMobileSessionTabsResult {
  return makeSnapshot(
    [
      {
        type: 'agent-session',
        id: CHAT_TAB_ID,
        sessionId: 'sess-1',
        agent: 'claude',
        title: 'Claude',
        isActive: true
      }
    ],
    {
      worktree: WT,
      publicationEpoch: 'epoch-1',
      snapshotVersion: 2,
      activeGroupId: null,
      activeTabId: CHAT_TAB_ID,
      activeTabType: 'agent-session',
      ...(navigationIntent ? { navigationIntent } : {})
    }
  )
}

function apply(frame: RuntimeMobileSessionTabsResult): void {
  const decision = decideWebSessionTabsSnapshot(frame, ENV)
  expect(decision.apply).toBe(true)
  applyWebSessionTabsStorePatch(
    createWebSessionTabsSnapshotPatch(frame, ENV),
    { frames: [{ environmentId: ENV, worktreeId: WT, source: frame, decision }] },
    frame
  )
}

beforeEach(setup)
afterEach(() => {
  resetWebSessionTabsSyncTestState()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('switches the visible workspace when a follow frame names another workspace', () => {
  apply(snapshot('follow'))

  expect(useAppStore.getState().activeWorktreeId).toBe(WT)
  expect(useAppStore.getState().activeTabIdByWorktree[WT]).toBeTruthy()
})

it('keeps the visible workspace for an ordinary background publication', () => {
  apply(snapshot())

  expect(useAppStore.getState().activeWorktreeId).toBe(OTHER_WORKTREE)
})
