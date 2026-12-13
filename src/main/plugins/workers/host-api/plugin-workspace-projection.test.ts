import { describe, expect, it } from 'vitest'
import {
  pluginWorkspaceTerminal,
  projectPluginWorkspaceAgents
} from './plugin-workspace-projection'

const restored = {
  handle: 'term_restored',
  title: 'claude',
  tabId: 'pty:p1',
  leafId: 'pty:p1',
  recordedPaneKey: 'tab1:leaf1'
}
const row = {
  paneKey: 'tab1:leaf1',
  worktreeId: 'wt1',
  terminalHandle: 'term_before_restart',
  state: 'done' as const,
  stateStartedAt: 1
}

describe('projectPluginWorkspaceAgents', () => {
  it('names an unshown restored terminal by its recorded pane, unless a shown terminal holds it or another restored one claims it', () => {
    const terminalIds = (terminals: (typeof restored)[]) =>
      projectPluginWorkspaceAgents('wt1', terminals.map(pluginWorkspaceTerminal), [row]).map(
        (agent) => agent.terminalId
      )

    expect(terminalIds([restored])).toEqual(['term_restored'])
    expect(
      terminalIds([restored, { ...restored, handle: 'term_shown', tabId: 'tab1', leafId: 'leaf1' }])
    ).toEqual(['term_shown'])
    expect(terminalIds([restored, { ...restored, handle: 'term_other' }])).toEqual([null])
  })

  it('keeps exited rows out by default and lists them with sessionId only under includeExited', () => {
    const exitedRow = {
      paneKey: 'tab2:leaf2',
      worktreeId: 'wt1',
      state: 'done' as const,
      stateStartedAt: 2,
      providerSessionOnly: true as const,
      providerSession: { id: 'sess-abc-123' }
    }

    // Default: today's behaviour, an idle conversation is not listed at all.
    expect(projectPluginWorkspaceAgents('wt1', [], [exitedRow])).toEqual([])

    // Opt-in: the plugin can resolve it, with the exited state marked.
    expect(
      projectPluginWorkspaceAgents('wt1', [], [exitedRow], undefined, { includeExited: true })
    ).toEqual([
      {
        terminalId: null,
        title: null,
        agent: null,
        state: 'done',
        stateStartedAt: 2,
        sessionId: 'sess-abc-123',
        providerSessionOnly: true,
        task: null
      }
    ])
  })

  it('never marks a live row as providerSessionOnly, even with includeExited', () => {
    const liveRow = {
      paneKey: 'tab3:leaf3',
      worktreeId: 'wt1',
      state: 'working' as const,
      stateStartedAt: 3,
      providerSession: { id: 'sess-live-456' }
    }

    expect(
      projectPluginWorkspaceAgents('wt1', [], [liveRow], undefined, { includeExited: true })
    ).toEqual([
      {
        terminalId: null,
        title: null,
        agent: null,
        state: 'working',
        stateStartedAt: 3,
        sessionId: 'sess-live-456',
        task: null
      }
    ])
  })
})
