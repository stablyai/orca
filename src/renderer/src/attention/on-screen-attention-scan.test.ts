import { afterEach, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { useAppStore } from '@/store/index'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { registerAgentSubjectReadCapture } from './agent-subject-read-actions'
import { startOnScreenAttentionScan } from './on-screen-attention-scan'

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
})
it.each([
  'unchanged',
  'switch',
  'new reply',
  'switch back',
  'host change',
  'view superseded'
] as const)('does not transfer delayed presence credit: %s', async (scenario) => {
  const workspace = 'repo::/one'
  const sessions = ['one', 'two']
  const tabs = sessions.map((id, i) => ({
    id: `tab-${id}`,
    entityId: id,
    groupId: 'g',
    worktreeId: workspace,
    contentType: 'agent-session' as const,
    agentSessionAgent: 'codex' as const,
    label: 'Chat',
    customLabel: null,
    color: null,
    sortOrder: i,
    createdAt: 0
  }))
  const group = (i: number) => ({
    [workspace]: [
      { id: 'g', worktreeId: workspace, activeTabId: tabs[i].id, tabOrder: tabs.map((t) => t.id) }
    ]
  })
  const statuses = (turn: number) =>
    acceptedAgentStatuses(
      sessions.map((id, i) => [
        chatPaneKey(id),
        {
          paneKey: chatPaneKey(id),
          state: 'done',
          prompt: '',
          stateStartedAt: i === 0 ? turn : 5,
          updatedAt: i === 0 ? turn : 5,
          stateHistory: []
        }
      ])
    )
  let sequence = 10
  let hostId = 'host-a'
  const captures = sessions.map((id) =>
    registerAgentSubjectReadCapture(chatPaneKey(id), () => ({
      sessionId: id,
      target: { kind: 'environment', environmentId: hostId },
      observationKey: `reply-${sequence}`,
      observedCursor: { epoch: 'epoch', sequence }
    }))
  )
  vi.stubGlobal('document', { visibilityState: 'visible', hasFocus: () => true })
  useAppStore.setState({
    activeView: 'terminal',
    activeWorktreeId: workspace,
    groupsByWorktree: group(0),
    unifiedTabsByWorktree: { [workspace]: tabs },
    agentStatusByPaneKey: statuses(5)
  })
  const check = Promise.withResolvers<boolean>()
  const nextCheck = Promise.withResolvers<boolean>()
  let first = true
  const stop = startOnScreenAttentionScan(useAppStore, {
    readDesktopAway: () => {
      if (!first) {
        return nextCheck.promise
      }
      first = false
      return check.promise
    },
    subscribeStructuredViews: () => () => {},
    subscribePresenceSignals: () => () => {}
  })
  try {
    if (scenario === 'switch' || scenario === 'switch back') {
      useAppStore.setState({ groupsByWorktree: group(1) })
      if (scenario === 'switch back') {
        useAppStore.setState({ groupsByWorktree: group(0) })
      }
    } else if (scenario === 'new reply') {
      sequence++
      useAppStore.setState({ agentStatusByPaneKey: statuses(20) })
    }
    if (scenario === 'host change') {
      hostId = 'host-b'
    }
    if (scenario === 'view superseded') {
      sequence++
    }
    check.resolve(false)
    await new Promise<void>((resolve) => setImmediate(resolve))
    const marks = useAppStore.getState().acknowledgedAgentsByPaneKey
    if (scenario === 'unchanged') {
      expect(marks[chatPaneKey('one')]).toBeGreaterThanOrEqual(5)
    } else {
      expect(marks[chatPaneKey('one')]).toBeUndefined()
    }
    expect(marks[chatPaneKey('two')]).toBeUndefined()
    if (scenario === 'switch') {
      nextCheck.resolve(false)
      await new Promise<void>((resolve) => setImmediate(resolve))
      const nextMarks = useAppStore.getState().acknowledgedAgentsByPaneKey
      expect(nextMarks[chatPaneKey('one')]).toBeUndefined()
      expect(nextMarks[chatPaneKey('two')]).toBeGreaterThanOrEqual(5)
    }
  } finally {
    stop()
    for (const remove of captures) {
      remove()
    }
  }
})
