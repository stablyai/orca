// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { useTabAgent } from './use-tab-agent'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const WT = 'repo-1::/work/feature'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function quitFocused(focused: string, launch: Partial<TerminalTab>) {
  const tab: TerminalTab = {
    id: 'tab-1',
    ptyId: null,
    worktreeId: WT,
    title: 'Terminal 1',
    defaultTitle: 'Terminal 1',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0,
    ...launch
  }
  const leaf = (leafId: string) => ({ type: 'leaf' as const, leafId })
  const foreground = (agent: 'codex' | null) => ({
    paneForegroundAgentByPaneKey: {
      [`tab-1:${focused}`]: { agent, shellForeground: agent === null }
    }
  })
  useAppStore.setState({
    tabsByWorktree: { [WT]: [tab] },
    ptyIdsByTabId: { 'tab-1': ['pty-a', 'pty-b'] },
    terminalLayoutsByTabId: {
      'tab-1': {
        root: { type: 'split', direction: 'vertical', first: leaf(A), second: leaf(B) },
        activeLeafId: focused,
        expandedLeafId: null,
        ptyIdsByLeafId: { [A]: 'pty-a', [B]: 'pty-b' }
      }
    },
    ...foreground('codex')
  })
  const current = () => useAppStore.getState().tabsByWorktree[WT][0]
  const { rerender } = renderHook(() => useTabAgent(current()))
  act(() => useAppStore.setState(foreground(null)))
  rerender()
  return current()
}

it('forgets only the copy of the split pane whose agent quit', () => {
  const copies = { [A]: 'codex.gateway', [B]: 'codex.other' }
  const first = quitFocused(A, {
    launchAgent: 'codex',
    launchAgentCopy: 'codex.gateway',
    launchAgentCopiesByLeafId: copies
  })
  expect(first).not.toHaveProperty('launchAgent')
  expect(first).not.toHaveProperty('launchAgentCopy')
  expect(first.launchAgentCopiesByLeafId).toEqual({ [B]: 'codex.other' })
})

it('notices a split copy quitting after the tab has no launch of its own', () => {
  const tab = quitFocused(B, { launchAgentCopiesByLeafId: { [B]: 'codex.other' } })
  expect(tab.launchAgentCopiesByLeafId).toEqual({})
})
