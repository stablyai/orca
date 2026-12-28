import { expect, it, vi } from 'vitest'
import { createAgentCompletionCoordinator } from './agent-completion-coordinator'
import { hookLaneTitleTurnEndEvidence } from './hook-lane/agent-hook-turn-end-ownership'

const { row } = vi.hoisted(() => ({
  row: {
    agentType: 'claude' as const,
    prompt: 'work',
    state: 'working' as const,
    stateStartedAt: 1,
    turnCompletedAt: 2,
    mainAgent: {
      state: 'done' as const,
      outcome: 'failure' as const,
      stateStartedAt: 2,
      limitSwitchRegistered: true as const
    }
  }
}))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({ settings: {}, agentStatusByPaneKey: new Map([['pane', row]]) })
  }
}))
vi.mock('./hook-lane/agent-hook-completion-notifications', () => ({
  hookLaneCanAnnouncePaneTurnEnd: () => true
}))

it('keeps an open terminal’s idle title from claiming a failed lead while its command runs', () => {
  vi.useFakeTimers({ now: 0 })
  const alerts: string[] = []
  const options = {
    paneKey: 'pane',
    getPtyId: () => 'pty',
    isLive: () => true,
    inspectProcess: async () => ({ foregroundProcess: null, hasChildProcesses: false })
  }
  const hook = createAgentCompletionCoordinator({
    ...options,
    statusLane: 'hook',
    dispatchCompletion: () => alerts.push('hook')
  })
  const terminal = createAgentCompletionCoordinator({
    ...options,
    statusLane: 'pty',
    titleTurnEndEvidence: (title, agent) =>
      hookLaneTitleTurnEndEvidence('pane', 'pty', title, agent),
    dispatchCompletion: () => alerts.push('title')
  })
  try {
    hook.observeHookStatus({ ...row, turnCompletedAt: undefined, mainAgent: undefined })
    terminal.observeTitleWorking()
    hook.observeHookStatus(row)
    terminal.observeClassifiedTitleCompletion('Claude Code')
    vi.advanceTimersByTime(9999)
    expect(alerts).toEqual([])
    vi.advanceTimersByTime(1)
    expect(alerts).toEqual(['hook'])
  } finally {
    terminal.dispose()
    hook.dispose()
    vi.useRealTimers()
  }
})
