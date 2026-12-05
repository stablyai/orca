import { describe, expect, it } from 'vitest'
import {
  pluginWorkspaceTerminal,
  projectPluginWorkspaceAgents,
  projectPluginWorkspaceContext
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
})

describe('projectPluginWorkspaceContext activeTerminalId', () => {
  const base = { worktreeId: 'wt1', branch: 'main', displayName: 'wt1' }
  const terminals = [
    { handle: 'term_a', title: 'a', tabId: 'tab1', leafId: 'leaf1' },
    { handle: 'term_b', title: 'b', tabId: 'tab2', leafId: 'leaf1' },
    { handle: 'term_c', title: 'c', tabId: 'tab2', leafId: 'leaf2' }
  ].map(pluginWorkspaceTerminal)
  const activeId = (activeTerminal?: { tabId: string; leafId?: string }) =>
    projectPluginWorkspaceContext(
      { ...base, ...(activeTerminal ? { activeTerminal } : {}) },
      terminals
    )?.activeTerminalId

  it('names the focused pane of the active terminal tab, and nothing it cannot pin down', () => {
    expect(activeId({ tabId: 'tab1', leafId: 'leaf1' })).toBe('term_a')
    expect(activeId({ tabId: 'tab2', leafId: 'leaf2' })).toBe('term_c')
    expect(activeId({ tabId: 'tab1' })).toBe('term_a')
    // A split tab with no known focused pane, an unlisted tab, and a non-terminal tab.
    expect(activeId({ tabId: 'tab2' })).toBeUndefined()
    expect(activeId({ tabId: 'tab9', leafId: 'leaf1' })).toBeUndefined()
    expect(activeId()).toBeUndefined()
  })
})
