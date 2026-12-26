import { expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { useAppStore } from '@/store'
import { resolveTerminalTabActivityStatus } from './terminal-tab-activity-status'

// #53451 shared one full scan across tabs, but still revisited every pane on every streamed update.
it.each([10, 100])('does not re-read unrelated addresses among %i panes', (count) => {
  vi.useFakeTimers()
  const original = useAppStore.getState().agentStatusByPaneKey.capture()
  let unrelatedReads = 0
  function entry(key: string): AgentStatusEntry {
    return {
      get paneKey() {
        if (key !== 'terminal-1:1') {
          unrelatedReads++
        }
        return key
      },
      state: 'working',
      prompt: '',
      updatedAt: Date.now(),
      stateStartedAt: Date.now(),
      stateHistory: []
    }
  }
  function publish(keys: string[]): void {
    useAppStore.setState((s) => ({
      agentStatusByPaneKey: s.agentStatusByPaneKey.replace(
        keys.map((key) => [key, entry(key)] as const)
      )
    }))
  }
  function read() {
    const { agentStatusByPaneKey, agentStatusEpoch } = useAppStore.getState()
    return resolveTerminalTabActivityStatus({
      tab: { id: 'terminal-0', title: 'Shell' },
      agentStatusByPaneKey,
      agentStatusEpoch
    })
  }
  try {
    publish(Array.from({ length: count }, (_, i) => `terminal-${i}:1`))
    expect(read()).toBe('working')
    publish(['terminal-1:1'])
    unrelatedReads = 0
    expect(read()).toBe('working')
    expect(unrelatedReads).toBe(0)
  } finally {
    useAppStore.setState({ agentStatusByPaneKey: original })
    vi.useRealTimers()
  }
})
