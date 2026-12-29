import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { followWorkspaceSleep } from '@/components/sidebar/workspace-actions/sleep/workspace-sleep-follower'
import { getPaneSpawnDeferral } from '@/lib/agent-session/resume/pane-spawn-deferral-registry'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { ConnectPanePtySession } from './connect-pane-pty-session'
import { installRunDeferredConnect } from './run-deferred-connect'

vi.mock('./deferred-session-attach', () => ({ runDeferredSessionAttach: () => {} }))

const WT = 'repo-1::/work/wt-tab-window-sleep'
const LEAF_ID = '1b9e4c27-8a3d-4f60-b5e2-9c7d0a6f3e18'

function showTab(id: string, ptyId: string): void {
  const tab: TerminalTab = {
    id,
    ptyId,
    worktreeId: WT,
    title: 'zsh',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
  useAppStore.setState((state) => ({
    tabsByWorktree: { [WT]: [...(state.tabsByWorktree[WT] ?? []), tab] },
    ptyIdsByTabId: { ...state.ptyIdsByTabId, [id]: [ptyId] },
    terminalLayoutsByTabId: {
      ...state.terminalLayoutsByTabId,
      [id]: {
        root: { type: 'leaf', leafId: LEAF_ID },
        activeLeafId: LEAF_ID,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_ID]: ptyId }
      }
    }
  }))
}

function connectPane(tabId: string): ConnectPanePtySession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the connect gate reads only these fields.
  const session = {
    cacheKey: makePaneKey(tabId, LEAF_ID),
    connectFallbackTimer: null,
    connectStarted: false,
    disposed: false,
    waitTeardowns: [],
    cancelScheduledConnectFrame: () => {},
    transport: { getPtyId: () => null },
    deps: { worktreeId: WT, tabId, isVisibleRef: { current: true } },
    pane: { id: 1, leafId: LEAF_ID, terminal: { cols: 80, rows: 24, focus: () => {} } }
  } as unknown as ConnectPanePtySession
  installRunDeferredConnect(session)
  session.runDeferredConnect()
  return session
}

async function sleepWorkspace(): Promise<void> {
  followWorkspaceSleep({ worktreeId: WT, phase: 'started' })
  await followWorkspaceSleep({
    worktreeId: WT,
    phase: 'ended',
    slept: true,
    stoppedPtyIds: null,
    records: null
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('window', { api: { ownership: { windowKey: 'win-tabs', windowKind: 'tab' } } })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('holds only the panes a sleep stopped, each until its own resume', async () => {
  showTab('tab-a', 'pty-a')
  showTab('tab-b', 'pty-b')
  await sleepWorkspace()
  showTab('tab-added', 'pty-added')

  const [a, b, added] = ['tab-a', 'tab-b', 'tab-added'].map(connectPane)
  expect([a, b, added].map((pane) => pane?.connectStarted)).toEqual([false, false, true])
  expect(getPaneSpawnDeferral(makePaneKey('tab-a', LEAF_ID))?.reason).toBe('workspace_slept')

  getPaneSpawnDeferral(makePaneKey('tab-a', LEAF_ID))?.resume()
  expect([a, b].map((pane) => pane?.connectStarted)).toEqual([true, false])
})

it('connects a slept pane that comes back after its tab left this window', async () => {
  showTab('tab-moved', 'pty-moved')
  await sleepWorkspace()
  useAppStore.setState({ tabsByWorktree: { [WT]: [] } })
  showTab('tab-moved', 'pty-moved')

  expect(connectPane('tab-moved').connectStarted).toBe(true)
})
