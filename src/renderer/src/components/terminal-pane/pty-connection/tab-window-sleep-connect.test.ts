import { attachToMainResumedSleepPane } from './spawn/main-resumed-sleep-pane'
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

it('settles a refused wake once with the removed account reason instead of retrying', async () => {
  const tabId = 'tab-refused'
  showTab(tabId, 'pty-old')
  await sleepWorkspace()
  const session = connectPane(tabId)
  const failures: string[] = []
  const detail = "OpenCode account removed\nThis terminal's conversation was deleted with it."
  vi.stubGlobal('window', {
    api: {
      worktrees: {
        resumeSleptPane: async () => {
          throw new Error(
            `Error invoking remote method 'worktrees:resumeSleptPane': Error: ${detail}`
          )
        }
      }
    }
  })
  session.tabGeneration = useAppStore.getState().tabsByWorktree[WT]?.[0]?.generation ?? 0
  session.transportStreamGeneration = 0
  session.deps.onPtyErrorRef = { current: (_, message) => failures.push(message) }
  session.settlePaneAttachAttempt = (status) => failures.push(status)
  const result = await attachToMainResumedSleepPane(
    session,
    { worktreeId: WT, tabId, leafId: LEAF_ID },
    {
      agent: 'opencode',
      command: 'opencode',
      launchToken: 't',
      launchConfig: { agentArgs: '', agentEnv: {} },
      resumeProviderSession: { key: 'session_id', id: 'ses_1' },
      resumeOrigin: 'saved',
      useLiveEntry: false,
      hasSleepingRecord: true,
      sleepingRecordEntry: null
    },
    {}
  )
  expect(result).toBeNull()
  expect(failures).toEqual([expect.stringContaining(detail), 'failed'])
})
