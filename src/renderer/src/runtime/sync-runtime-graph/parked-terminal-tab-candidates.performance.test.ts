import { describe, expect, it } from 'vitest'
import { indexTerminalTabIdsByPtyId } from './parked-terminal-tab-candidates'

// Guards #56625: focus/active-leaf and divider-ratio updates replace terminalLayoutsByTabId
// without changing PTY membership and must not rebuild the parked-tab ptyId -> tabIds index.
describe('parked-terminal-tab-candidates performance contract', () => {
  it('reuses the pty index when only focus, ratios or leaf order change', () => {
    const layout = (activeLeafId: string, ptyIdsByLeafId: Record<string, string>) => ({
      root: null,
      activeLeafId,
      expandedLeafId: null,
      ptyIdsByLeafId
    })
    const tab1Ptys = { 'leaf-1': 'pty-1', 'leaf-2': 'pty-2' }
    const base = {
      'tab-1': layout('leaf-1', tab1Ptys),
      'tab-2': layout('leaf-3', { 'leaf-3': 'pty-3' })
    }
    const index = indexTerminalTabIdsByPtyId(base)

    const focused = { ...base, 'tab-1': layout('leaf-2', tab1Ptys) }
    const resnapshotted = {
      ...focused,
      'tab-1': layout('leaf-2', { 'leaf-2': 'pty-2', 'leaf-1': 'pty-1' }),
      'tab-2': layout('leaf-3', { 'leaf-3': 'pty-3' })
    }
    expect(indexTerminalTabIdsByPtyId(focused)).toBe(index)
    expect(indexTerminalTabIdsByPtyId(resnapshotted)).toBe(index)
  })
})
