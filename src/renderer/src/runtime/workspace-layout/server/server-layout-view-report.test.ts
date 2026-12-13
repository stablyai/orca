import { describe, expect, it, vi } from 'vitest'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { createServerViewReport } from './server-layout-view-report'

const calls = vi.hoisted((): { method: string; params: unknown }[] => [])

vi.mock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string, params: unknown) => {
    calls.push({ method, params })
    return { ok: true }
  }
}))

describe('paired desktop view report', () => {
  it("names tabs and terminal panes by the server's ids, not the frames' drawn ids", () => {
    const terminal = toWebTerminalSurfaceTabId('server-terminal')
    const report = createServerViewReport('env-1', {
      serverTabId: (_key, desktopTabId) => (desktopTabId === terminal ? 'server-tab' : null)
    })
    report.update(
      {
        activeGroupIdByWorktree: { ws: 'group-1' },
        groupsByWorktree: {
          ws: [{ id: 'group-1', activeTabId: terminal, recentTabIds: ['editor-tab', terminal] }]
        },
        tabsByWorktree: { ws: [{ id: terminal }] },
        terminalLayoutsByTabId: {
          [terminal]: { activeLeafId: 'leaf-1', expandedLeafId: null }
        }
      },
      new Set(['ws'])
    )
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      method: 'layout.reportView',
      params: {
        activeGroupByWorkspace: { ws: 'group-1' },
        viewByWorkspace: {
          ws: {
            activeGroupId: 'group-1',
            activeTabByGroup: { 'group-1': 'server-tab' },
            recentTabsByGroup: { 'group-1': ['editor-tab', 'server-tab'] },
            focusedLeafByTab: { 'server-terminal': 'leaf-1' },
            expandedLeafByTab: { 'server-terminal': null }
          }
        }
      }
    })
  })

  it('resends a workspace whose pane focus changed, and nothing when only other records did', () => {
    calls.length = 0
    const report = createServerViewReport('env-1', { serverTabId: () => null })
    const drawn = new Set(['ws'])
    const tabs = { ws: [{ id: 'tab' }] }
    const state = {
      activeGroupIdByWorktree: { ws: 'group-1' },
      groupsByWorktree: { ws: [{ id: 'group-1', activeTabId: 'tab' }] },
      tabsByWorktree: tabs,
      terminalLayoutsByTabId: { tab: { activeLeafId: 'leaf-1', expandedLeafId: null } }
    }
    report.update(state, drawn)
    report.update(
      {
        ...state,
        terminalLayoutsByTabId: { tab: { activeLeafId: 'leaf-2', expandedLeafId: null } }
      },
      drawn
    )
    expect(calls).toHaveLength(2)
    expect(calls[1]).toMatchObject({
      params: { viewByWorkspace: { ws: { focusedLeafByTab: { tab: 'leaf-2' } } } }
    })

    const focused = {
      ...state,
      terminalLayoutsByTabId: { tab: { activeLeafId: 'leaf-2', expandedLeafId: null } }
    }
    report.update({ ...focused, tabsByWorktree: { ...tabs, other: [{ id: 'other-tab' }] } }, drawn)
    expect(calls).toHaveLength(2)
  })
})
