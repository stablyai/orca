import { useAppStore } from '@/store'
import { workingWorkspace } from './quibo-pipeline.test-fixture'

/** The agent of T-101 runs a command. */
export function seedWorkingAgent(): void {
  const paneKey = 'tab-101:00000000-0000-4000-8000-000000000001'
  const now = Date.now()
  useAppStore.setState((state) => ({
    tabsByWorktree: {
      ...state.tabsByWorktree,
      [workingWorkspace.id]: [
        {
          id: 'tab-101',
          ptyId: 'pty-101',
          worktreeId: workingWorkspace.id,
          title: 'claude',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: now
        }
      ]
    },
    ptyIdsByTabId: { ...state.ptyIdsByTabId, 'tab-101': ['pty-101'] },
    agentStatusByPaneKey: state.agentStatusByPaneKey.replace([
      [
        paneKey,
        {
          state: 'working',
          prompt: '',
          updatedAt: now,
          stateStartedAt: now,
          agentType: 'claude',
          paneKey,
          tabId: 'tab-101',
          worktreeId: workingWorkspace.id,
          stateHistory: [],
          toolName: 'Bash',
          toolInput: 'pnpm test src/cart'
        }
      ]
    ]),
    agentStatusEpoch: state.agentStatusEpoch + 1
  }))
}
