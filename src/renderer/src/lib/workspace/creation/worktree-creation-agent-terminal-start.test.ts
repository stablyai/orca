import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { settleAgentLaunchPaneStart } from '@/lib/agent-session/launch/pane/agent-launch-pane-start'
import { watchSeededAgentTerminalStart } from './worktree-creation-agent-terminal-start'

const WT = 'repo-1::/repo/feature'
const TAB = 'tab-agent'

function seedAgentTerminal(leafId = 'leaf-agent'): void {
  useAppStore.setState({
    tabsByWorktree: {
      [WT]: [
        {
          id: TAB,
          worktreeId: WT,
          title: 'Claude',
          ptyId: null,
          launchAgent: 'claude'
        } as never
      ]
    },
    pendingStartupByTabId: { [TAB]: { command: '', launchAgent: 'claude' } },
    terminalLayoutsByTabId: {
      [TAB]: {
        root: { type: 'leaf', leafId },
        activeLeafId: leafId,
        expandedLeafId: null
      }
    },
    ptyIdsByTabId: {}
  })
}

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('watchSeededAgentTerminalStart', () => {
  it('confirms the spawn only when the pane reports its PTY', async () => {
    seedAgentTerminal()
    const started = watchSeededAgentTerminalStart(WT, 'claude')
    settleAgentLaunchPaneStart(TAB, 'leaf-agent', 'pty-1')
    await expect(started).resolves.toBe(true)
  })

  it('reports an unconfirmed spawn when the pane start fails', async () => {
    seedAgentTerminal()
    const started = watchSeededAgentTerminalStart(WT, 'claude')
    settleAgentLaunchPaneStart(TAB, 'leaf-agent', null)
    await expect(started).resolves.toBe(false)
  })

  it('reports an unconfirmed spawn when no agent terminal was seeded', async () => {
    await expect(watchSeededAgentTerminalStart(WT, 'claude')).resolves.toBe(false)
  })
})
