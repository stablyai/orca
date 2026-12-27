import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { applyWorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { SshConnectionStatus } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import type { SessionApi } from './workspace-session-host-persistence'
import { subscribeWorkspaceSessionHostWrites } from './workspace-session-host-write-subscriber'

const DEBOUNCE_MS = 150

function sshTarget(status: SshConnectionStatus) {
  return new Map([['c', { targetId: 'c', status, error: null, reconnectAttempt: 0 }]])
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

it('a title save after an SSH disconnect clears the remote partition’s reconnect targets', async () => {
  const partitions = new Map<string, WorkspaceSessionState>()
  const views = new Map<string, WindowViewRecord>()
  const api: SessionApi = {
    get: async () => {
      throw new Error('not read in this flow')
    },
    patch: async () => {},
    patchEntries: async (patch, hostId = 'local', view) => {
      const before = partitions.get(hostId) ?? getDefaultWorkspaceSession()
      partitions.set(hostId, { ...before, ...applyWorkspaceSessionEntriesPatch(before, patch) })
      if (view) {
        views.set(hostId, view)
      }
      return { status: 'applied' }
    }
  }
  const store = createTestStore()
  const stop = subscribeWorkspaceSessionHostWrites({
    store,
    api,
    acknowledged: new AcknowledgedWorkspaceSessionEntries(),
    debounceMs: DEBOUNCE_MS
  })
  try {
    const worktree = makeWorktree({ id: `${TEST_REPO.id}::/wt`, repoId: TEST_REPO.id, path: '/wt' })
    seedStore(store, {
      repos: [{ ...TEST_REPO, connectionId: 'c' }],
      worktreesByRepo: { [TEST_REPO.id]: [worktree] },
      tabsByWorktree: { [worktree.id]: [makeTab({ id: 'tab', worktreeId: worktree.id })] },
      activeWorktreeId: worktree.id
    })
    store.setState({
      sshConnectionStates: sshTarget('connected'),
      workspaceSessionReady: true,
      hydrationSucceeded: true
    })
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    store.setState({ sshConnectionStates: sshTarget('disconnected') })
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)

    store.getState().updateTabTitle('tab', 'Claude Code — Renamed')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)

    const remote = partitions.get('ssh:c')
    expect(views.get('ssh:c')?.terminalRows?.tab?.title).toBe('Claude Code — Renamed')
    expect(remote?.activeConnectionIdsAtShutdown).toBeUndefined()
  } finally {
    stop()
  }
})
