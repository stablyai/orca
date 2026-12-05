import { describe, expect, it } from 'vitest'
import { activeTerminalOfSession } from './active-worktree-context-fallback'

describe('activeTerminalOfSession', () => {
  const session = {
    activeTabTypeByWorktree: { wt1: 'terminal', wt2: 'file' },
    activeTabIdByWorktree: { wt1: 'tab1', wt2: 'tab2' },
    terminalLayoutsByTabId: { tab1: { activeLeafId: 'leaf2' }, tab2: { activeLeafId: 'leaf1' } }
  }

  it('gives the active tab and its focused pane only while the workspace shows a terminal', () => {
    expect(activeTerminalOfSession(session, 'wt1')).toEqual({ tabId: 'tab1', leafId: 'leaf2' })
    expect(activeTerminalOfSession(session, 'wt2')).toBeUndefined()
    expect(activeTerminalOfSession(session, 'nope', 'wt1')).toEqual({
      tabId: 'tab1',
      leafId: 'leaf2'
    })
    expect(activeTerminalOfSession(undefined, 'wt1')).toBeUndefined()
  })

  it('maps a paired-server tab to the host tab id and leaf, and leaves a local id alone', () => {
    const paired = {
      activeTabTypeByWorktree: { wt: 'terminal' },
      activeTabIdByWorktree: { wt: 'web-terminal-hostTab%3A%3Ahostleaf' },
      terminalLayoutsByTabId: { 'web-terminal-hostTab%3A%3Ahostleaf': { activeLeafId: 'stale' } }
    }
    expect(activeTerminalOfSession(paired, 'wt')).toEqual({
      tabId: 'hostTab',
      leafId: 'hostleaf'
    })
    const bare = {
      activeTabTypeByWorktree: { wt: 'terminal' },
      activeTabIdByWorktree: { wt: 'web-terminal-hostTab' },
      terminalLayoutsByTabId: { 'web-terminal-hostTab': { activeLeafId: 'layoutLeaf' } }
    }
    expect(activeTerminalOfSession(bare, 'wt')).toEqual({ tabId: 'hostTab', leafId: 'layoutLeaf' })
    expect(activeTerminalOfSession(session, 'wt1')).toEqual({ tabId: 'tab1', leafId: 'leaf2' })
  })
})
