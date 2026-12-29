// A finished worker folds on this answer, so a wrong "quiet" hides an agent that still works or failed.
import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { workspaceHasAttention, workspaceKeepsLine } from './bot-sidebar-attention'

const report = (state: 'working' | 'done') =>
  useAppStore
    .getState()
    .setAgentStatus('tab:1', { state, prompt: '', agentType: 'claude' }, 'Shell', undefined, {
      tabId: 'tab',
      worktreeId: 'wt'
    })
const answers = () => {
  const state = useAppStore.getState()
  return {
    keepsLine: workspaceKeepsLine(state, 'wt'),
    holdsOlderChat: workspaceHasAttention(state, 'wt')
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  useAppStore.setState({
    tabsByWorktree: { wt: [makeTab({ id: 'tab', worktreeId: 'wt', title: 'Shell' })] },
    ptyIdsByTabId: { tab: ['pty'] }
  })
  return () => vi.useRealTimers()
})

it('lets a finished worker fold while its terminal is only open, not one whose agent went quiet at work', async () => {
  report('done')
  await vi.advanceTimersByTimeAsync(31 * 60_000)
  // The older chats' rule still counts an open terminal.
  expect(answers()).toEqual({ keepsLine: false, holdsOlderChat: true })

  report('working')
  await vi.advanceTimersByTimeAsync(31 * 60_000)
  expect(answers()).toEqual({ keepsLine: true, holdsOlderChat: true })
})
