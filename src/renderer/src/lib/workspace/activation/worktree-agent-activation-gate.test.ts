import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { gateWorktreeAgentActivation } from './worktree-agent-activation-gate'

const initial = useAppStore.getState()

afterEach(() => {
  useAppStore.setState(initial, true)
})

it.each(['chat', 'terminal'])(
  'keeps the selected %s when a pending recovery finishes',
  async (target) => {
    const worktreeId = 'folder:recovery'
    const paneKey = '7d0f3a52-6c1e-4b8a-9f2d-3e5b8c1a4d70:1b9e4c27-8a3d-4f60-b5e2-9c7d0a6f3e18'
    useAppStore.setState({
      activeWorktreeId: worktreeId,
      activeWorkspaceExecutionHostId: 'local',
      workspaceSessionReady: true,
      terminalStartupRestorationReady: false,
      sleepingAgentSessionsByPaneKey: {
        [paneKey]: {
          paneKey,
          worktreeId,
          agent: 'claude',
          origin: 'live',
          providerSession: { key: 'session_id', id: 'queued-recovery' },
          prompt: 'continue',
          state: 'working',
          capturedAt: 1000,
          updatedAt: 1000
        }
      }
    })
    const selected = useAppStore.getState().createTab(worktreeId)
    const first = gateWorktreeAgentActivation(worktreeId)
    if (target === 'chat') {
      useAppStore.setState({ activeTabType: 'agent-session', focusOnlyWorktreeId: worktreeId })
    } else {
      useAppStore.getState().setActiveTab(selected.id)
      expect(gateWorktreeAgentActivation(worktreeId, { suppressNavigation: true })).toBe(first)
      expect(gateWorktreeAgentActivation(worktreeId)).toBe(first)
    }
    useAppStore.setState({ terminalStartupRestorationReady: true })
    expect(await first).toBe('resumed')
    const state = useAppStore.getState()
    expect(state.tabsByWorktree[worktreeId]).toHaveLength(2)
    if (target === 'chat') {
      expect(state.activeTabType).toBe('agent-session')
    } else {
      expect(state.activeTabId).toBe(selected.id)
    }
  }
)
