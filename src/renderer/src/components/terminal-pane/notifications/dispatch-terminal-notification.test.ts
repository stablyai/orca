import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NotificationDispatchRequest } from '../../../../../shared/notifications/notification-settings-types'
import type { AgentCompletionStatusSnapshot } from '../agent-completion/agent-completion-coordinator-types'
import { dispatchTerminalNotification } from './dispatch-terminal-notification'

const delivered = vi.hoisted((): NotificationDispatchRequest[] => [])
vi.mock('@/attention/agent-attention-notification-delivery', () => ({
  deliverAgentAttentionNotification: (request: NotificationDispatchRequest) => {
    delivered.push(request)
  },
  readAgentAttentionNotificationSound: () => undefined
}))
vi.mock('./terminal-attention-surface', () => ({
  createTerminalAttentionSurface: () => ({
    hasLiveSession: () => true,
    admitSurface: () => ({ admitted: true, groupId: 'tab-1' }),
    isSurfaceViewed: () => false,
    isWorkspaceViewed: () => false,
    isWorkspaceActive: () => false,
    isWorkspaceMuted: () => false,
    resolveViewedSubjectKey: () => null
  })
}))

const NOW = 1_800_000_000_000

beforeEach(() => {
  delivered.length = 0
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

const paneKey = 'tab-1:11111111-1111-4111-8111-111111111111'
const approvalTitle = 'Claude Code - action required'
const doneSnapshot = (): AgentCompletionStatusSnapshot => ({
  state: 'done',
  agentType: 'claude',
  prompt: 'fix the parser',
  interrupted: true,
  stateStartedAt: NOW - 1_000
})

it('sends an approval title over a done hook row as needs input', () => {
  dispatchTerminalNotification('wt-1', {
    source: 'agent-task-complete',
    paneKey,
    terminalTitle: approvalTitle,
    agentStatusSnapshot: doneSnapshot()
  })

  expect(delivered).toHaveLength(1)
  expect(delivered[0]).toMatchObject({ agentState: 'blocked', agentPrompt: 'fix the parser' })
})

it('sends an approval title without a hook row as the title agent needing input', () => {
  dispatchTerminalNotification('wt-1', {
    source: 'agent-task-complete',
    paneKey,
    terminalTitle: approvalTitle
  })

  expect(delivered).toHaveLength(1)
  expect(delivered[0]).toMatchObject({ agentState: 'blocked', agentType: 'claude' })
})

it('keeps a plain title over a done hook row as done', () => {
  dispatchTerminalNotification('wt-1', {
    source: 'agent-task-complete',
    paneKey,
    terminalTitle: 'Claude Code',
    agentStatusSnapshot: doneSnapshot()
  })

  expect(delivered).toHaveLength(1)
  expect(delivered[0]).toMatchObject({ agentState: 'done', agentTurnOutcome: 'cancellation' })
})

it('sends a bell under an approval title without an agent state', () => {
  dispatchTerminalNotification('wt-1', {
    source: 'terminal-bell',
    paneKey,
    terminalTitle: approvalTitle
  })

  expect(delivered).toHaveLength(1)
  expect(delivered[0]).not.toHaveProperty('agentState')
})
