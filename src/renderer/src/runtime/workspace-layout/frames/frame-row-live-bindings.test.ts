import { describe, expect, it } from 'vitest'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import { frameRowLiveBindingsPatch } from './frame-row-live-bindings'

const row = (id: string): TerminalTab =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the patch reads only id and ptyId of a row.
  ({ id, worktreeId: 'ws', ptyId: null, title: id }) as TerminalTab

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a minimal published layout with only the tab and pane fields the patch reads.
const cache = {
  ws: {
    worktreeId: 'ws',
    groups: [],
    tabs: ['held', 'free'].map((id) => ({
      id,
      kind: 'terminal',
      entityId: id,
      executionHostId: 'runtime:env',
      createdAt: 1,
      customTitle: null,
      color: null,
      terminal: {
        root: { type: 'leaf', leafId: `leaf-${id}` },
        panes: [{ leafId: `leaf-${id}`, ptyId: `pty-${id}` }]
      }
    })),
    editorFiles: [],
    browserTabs: []
  }
} as unknown as WorkspaceLayoutCache

describe('frameRowLiveBindingsPatch', () => {
  it('binds rows to their live terminal, except a tab the window holds', () => {
    const state = {
      tabsByWorktree: { ws: [row('held'), row('free')] },
      ptyIdsByTabId: { held: ['pty-window'] },
      terminalLayoutsByTabId: {}
    }
    const patch = frameRowLiveBindingsPatch(state, cache, ['ws'], (_key, tabId) => tabId === 'held')

    expect(patch.tabsByWorktree?.ws?.map((tab) => [tab.id, tab.ptyId])).toEqual([
      ['held', null],
      ['free', 'pty-free']
    ])
    expect(patch.ptyIdsByTabId).toEqual({ held: ['pty-window'], free: ['pty-free'] })
  })
})
