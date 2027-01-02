import { afterEach, expect, it, vi } from 'vitest'
import { FOCUS_TERMINAL_PANE_EVENT } from '@/constants/terminal'
import { useAppStore } from '@/store/index'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { floatingWorkspaceToWorktree } from '#shared/workspace/identity/floating-workspace-worktree'
import type { TerminalPaneLayoutNode } from '#shared/workspace-layout/terminal-tab-types'
import { createActivityThreadActions } from './activity-thread-actions'

const PANE_A = '11111111-1111-4111-8111-111111111111'
const PANE_B = '22222222-2222-4222-8222-222222222222'
const SPLIT: TerminalPaneLayoutNode = {
  type: 'split',
  direction: 'vertical',
  first: { type: 'leaf', leafId: PANE_A },
  second: { type: 'leaf', leafId: PANE_B }
}

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

it('keeps the clicked split pane when its focus event beats the floating panel mount', () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('window', Object.assign(new EventTarget(), { api: {} }))
  const focusEvent = vi.fn()
  window.addEventListener(FOCUS_TERMINAL_PANE_EVENT, focusEvent)
  const tab = makeTab({ id: 'floating-tab', worktreeId: FLOATING_TERMINAL_WORKTREE_ID })
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/u'), floatingTerminalEnabled: false },
    // The save is still pending, so the panel cannot mount.
    updateSettings: () => new Promise(() => {}),
    tabsByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: [tab] },
    terminalLayoutsByTabId: {
      [tab.id]: { root: SPLIT, activeLeafId: PANE_A, expandedLeafId: null }
    }
  })

  createActivityThreadActions({
    getMarkAllReadThreads: () => [],
    acknowledgeAgents: () => {},
    unacknowledgeAgents: () => {}
  }).selectThread({
    paneKey: `${tab.id}:${PANE_B}`,
    paneTitle: 'Agent',
    worktree: floatingWorkspaceToWorktree('/home/u'),
    repo: null,
    tab,
    agentType: 'claude',
    currentAgentState: null,
    currentAgentEntry: null,
    responsePreview: '',
    latestTimestamp: 0,
    latestEvent: null,
    events: [],
    unread: false
  })
  frames.splice(0).forEach((frame) => frame(0))

  expect(focusEvent).toHaveBeenCalledOnce()
  expect(useAppStore.getState().settings?.floatingTerminalEnabled).toBe(false)
  expect(useAppStore.getState().terminalLayoutsByTabId[tab.id]).toMatchObject({
    root: SPLIT,
    activeLeafId: PANE_B
  })
})
