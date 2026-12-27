import { beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import type { ParsedAgentStatusPayload } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { acceptedAgentStatuses } from '../status-ownership/accepted-agent-statuses'

const paneKey = 'tab-a:11111111-1111-4111-8111-111111111111'
let clock = 1000

function report(payload: Partial<ParsedAgentStatusPayload>, sessionId?: string): void {
  clock += 1000
  useAppStore
    .getState()
    .setAgentStatus(
      paneKey,
      { state: 'working', prompt: 'go', agentType: 'claude', ...payload },
      undefined,
      { updatedAt: clock },
      { tabId: 'tab-a', worktreeId: 'wt-a' },
      sessionId ? { providerSession: { key: 'session_id', id: sessionId } } : undefined
    )
}

const retainedIsReply = () =>
  useAppStore.getState().agentStatusByPaneKey.get(paneKey)?.lastCompletedAssistantMessageIsReply

beforeEach(() => {
  useAppStore.setState({
    agentStatusByPaneKey: acceptedAgentStatuses(),
    agentConversationsByPaneKey: {},
    agentLaunchConfigByPaneKey: {},
    sleepingAgentSessionsByPaneKey: {},
    tabsByWorktree: { 'wt-a': [makeTab({ id: 'tab-a', worktreeId: 'wt-a' })] }
  })
})

it.each(['session-a', undefined])('keeps a reply across turns of one conversation (%s)', (id) => {
  report({}, id)
  report({ state: 'done', lastAssistantMessage: 'All tests pass.' }, id)
  report({ prompt: 'next' }, id)
  expect(retainedIsReply()).toBe(true)
})

it('does not treat an error as a reply', () => {
  report(
    { state: 'done', lastAssistantMessage: 'API Error', lastAssistantMessageIsToolOutput: true },
    'session-a'
  )
  report({ prompt: 'next' }, 'session-a')
  expect(retainedIsReply()).toBeUndefined()
})

it("does not carry an earlier conversation's reply into a new one", () => {
  report({ state: 'done', lastAssistantMessage: 'Secret from A.' }, 'session-a')
  report({ prompt: 'new' }, 'session-b')
  expect(retainedIsReply()).toBeUndefined()
  report({ prompt: 'new', toolName: 'Bash' }, 'session-b')
  expect(retainedIsReply()).toBeUndefined()
})

it('drops the reply when an agent without session ids clears its conversation', () => {
  report({ state: 'done', lastAssistantMessage: 'Secret from A.' })
  report({ state: 'done', sessionBoundary: true })
  report({ prompt: 'new' })
  expect(retainedIsReply()).toBeUndefined()
})
