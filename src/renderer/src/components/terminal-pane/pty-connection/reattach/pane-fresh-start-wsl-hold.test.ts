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

function connect(restoredPtyIdByLeafId: Record<string, string>) {
  const startFreshSpawn = vi.fn(async (..._args: unknown[]) => null)
  const session = {
    // Every pane carries its leaf id; only a saved PTY id for it marks a restore.
    deps: {
      restoredLeafId: 'leaf-1',
      restoredPtyIdByLeafId,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      paneTransportsRef: { current: new Map() }
    },
    pane: { id: 1 },
    cacheKey: 'tab-1:leaf-1',
    pendingSpawnKey: 'tab-1:1',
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
