import { expect, it, vi } from 'vitest'
import type { ConnectPanePtySession } from '../pty-connection/connect-pane-pty-session'
import { TerminalBellCompletionArbitration } from '../pty-connection/notifications/terminal-bell-completion-arbitration'
import { createAgentCompletionCoordinator } from './agent-completion-coordinator'
import { hookLaneTitleTurnEndEvidence } from './hook-lane/agent-hook-turn-end-ownership'

const { row, store } = await vi.hoisted(async () => ({
  store: (await import('zustand/vanilla')).createStore(() => ({
    settings: {},
    agentStatusByPaneKey: new Map<string, unknown>()
  })),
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
vi.mock('@/store', () => ({ useAppStore: store }))
vi.mock('@/store/index', () => ({ useAppStore: store }))
vi.mock('./hook-lane/agent-hook-completion-notifications', () => ({
  hookLaneCanAnnouncePaneTurnEnd: () => true
}))

it.each(['before', 'after', 'before a revised end', 'during background work'])(
  'yields to the switch when idle arrives %s',
  (order) => {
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
      dispatchCompletion: (title) => arbitration.scheduleCompletion(title)
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the live pane and notification transport participate.
    const arbitration = new TerminalBellCompletionArbitration({
      cacheKey: 'pane',
      transport: { getPtyId: options.getPtyId },
      agentCompletionCoordinator: terminal,
      deps: { dispatchNotification: () => alerts.push('title') }
    } as unknown as ConnectPanePtySession)
    try {
      const working = { ...row, turnCompletedAt: undefined, mainAgent: undefined }
      const done = { ...working, state: 'done' as const, turnEndedAt: 2 }
      hook.observeHookStatus(working)
      terminal.observeTitleWorking()
      const idle = () => terminal.observeClassifiedTitleCompletion('Claude Code')
      if (order === 'before a revised end') {
        store.setState({ agentStatusByPaneKey: new Map([['pane', done]]) })
        hook.observeHookStatus(done)
      }
      if (order.startsWith('before')) {
        idle()
        vi.advanceTimersByTime(15)
      }
      const end = order === 'during background work' ? row : { ...done, mainAgent: row.mainAgent }
      store.setState({ agentStatusByPaneKey: new Map([['pane', end]]) })
      hook.observeHookStatus(end)
      if (!order.startsWith('before')) {
        idle()
      }
      vi.advanceTimersByTime(9999)
      expect(alerts).toEqual([])
      vi.advanceTimersByTime(1)
      expect(alerts).toEqual(['hook'])
    } finally {
      arbitration.cancelPending()
      arbitration.dispose()
      store.setState({ agentStatusByPaneKey: new Map() })
      terminal.dispose()
      hook.dispose()
      vi.useRealTimers()
    }
  }
)
