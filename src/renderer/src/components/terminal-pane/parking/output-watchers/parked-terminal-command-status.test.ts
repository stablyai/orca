import { afterEach, expect, it, vi } from 'vitest'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { useAppStore } from '@/store/index'
import { createParkedTerminalCommandStatusPolicy } from './parked-terminal-command-status'

afterEach(() => {
  vi.useRealTimers()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('dates a changed parked prompt when work starts and keeps its time on repaint and completion', () => {
  vi.useFakeTimers()
  const tabId = 'parked-tab'
  const leafId = '11111111-1111-4111-8111-111111111111'
  const ptyId = 'parked-pty'
  const paneKey = makePaneKey(tabId, leafId)
  useAppStore.setState({
    ptyIdsByTabId: { [tabId]: [ptyId] },
    terminalLayoutsByTabId: {
      [tabId]: {
        root: null,
        activeLeafId: leafId,
        expandedLeafId: null,
        ptyIdsByLeafId: { [leafId]: ptyId }
      }
    }
  })
  const policy = createParkedTerminalCommandStatusPolicy({
    worktreeId: 'parked-worktree',
    tabId,
    paneId: 1,
    paneKey,
    ptyId
  })
  const entry = () => useAppStore.getState().agentStatusByPaneKey.get(paneKey)
  try {
    vi.setSystemTime(100)
    policy.onCommandCodeWorking('First question')
    vi.setSystemTime(200)
    policy.onCommandCodeWorking('Second question')
    expect(entry()).toMatchObject({ prompt: 'Second question', latestMessageAt: 200 })
    vi.setSystemTime(300)
    policy.onCommandCodeWorking(' Second question ')
    expect(entry()?.latestMessageAt).toBe(200)
    policy.onCommandCodeDone('Second question')
    vi.advanceTimersByTime(2000)
    expect(entry()).toMatchObject({ state: 'done', latestMessageAt: 200 })
  } finally {
    policy.dispose()
  }
})
