// A new tab or split is the user's own act (#35813); only a restored pane's fresh start waits on a stopped distro.
import { expect, it, vi } from 'vitest'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({ tabsByWorktree: {}, ptyIdsByTabId: {}, terminalPaneStartsByPaneKey: {} })
  }
}))
vi.mock('@/runtime/sync-runtime-graph/graph-sync-scheduler', () => ({
  scheduleRuntimeGraphSync: () => {}
}))
vi.mock('../spawn/main-starts-pane', () => ({
  isPureClientPairedPane: () => false,
  mainStartsLocalPane: () => false
}))
vi.mock('@/lib/workspace/activation/workspace-switch-user-act', () => ({
  takeRecentWorkspaceSwitchWake: () => false
}))

import { runDeferredSessionReattachChoice } from './deferred-session-reattach-choice'
import { noteLaunchSessionPanes } from '@/lib/workspace/persistence/launch-session-panes'
import type { WorkspaceSessionState } from '../../../../../../shared/workspace-session/workspace-session-state-types'

function connect(restoredPtyIdByLeafId: Record<string, string>, tabId = 'tab-1') {
  const startFreshSpawn = vi.fn(async (..._args: unknown[]) => null)
  const session = {
    // Every pane carries its leaf id; only a saved PTY id for it marks a restore.
    deps: {
      restoredLeafId: 'leaf-1',
      restoredPtyIdByLeafId,
      tabId,
      worktreeId: 'wt-1',
      paneTransportsRef: { current: new Map() }
    },
    pane: { id: 1 },
    cacheKey: `${tabId}:leaf-1`,
    pendingSpawnKey: `${tabId}:1`,
    runtimeEnvironmentId: null,
    getSleepingRecordForPane: () => null,
    startFreshSpawn
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the choice reads only these fields on this path.
  runDeferredSessionReattachChoice(session as unknown as ConnectPanePtySession)
  return startFreshSpawn.mock.calls[0]
}

it('starts a new WSL pane without the passive restore hold', () => {
  expect(connect({})).toEqual([undefined, {}])
})

it('starts a restored pane whose saved PTY it cannot reattach with the passive restore hold', () => {
  // A saved id owned by another worktree is never reattached, so the pane starts fresh.
  const [, options] = connect({ 'leaf-1': 'wt-other@@pty-1' })
  expect(options).toEqual({ onPassiveWslHold: expect.any(Function) })
})

it('starts a pane the launch session restored with the passive restore hold, even with no saved PTY', () => {
  // A pane quit while held never got a PTY id; it is still a restore, not the user's start.
  const layout = {
    root: { type: 'leaf', leafId: 'leaf-1' },
    activeLeafId: 'leaf-1',
    expandedLeafId: null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only tabs and layouts are read.
  noteLaunchSessionPanes({
    tabsByWorktree: { 'wt-1': [{ id: 'tab-launch' }] },
    terminalLayoutsByTabId: { 'tab-launch': layout }
  } as unknown as WorkspaceSessionState)
  expect(connect({}, 'tab-launch')[1]).toEqual({ onPassiveWslHold: expect.any(Function) })
  expect(connect({}, 'tab-new')).toEqual([undefined, {}])
})
