// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionStatusEvent } from '../../../../shared/agent-session/agent-session-wire'
import { resetStructuredAgentSessionStatusFeedsForTests } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { WslMovedChatRow } from './WslMovedChatRow'

const host = vi.hoisted((): { emit: ((event: AgentSessionStatusEvent) => void) | null } => ({
  emit: null
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSessionStatus: async (
    _target: unknown,
    onEvent: (event: AgentSessionStatusEvent) => void
  ) => {
    host.emit = onEvent
    return { unsubscribe: () => {} }
  }
}))

afterEach(() => {
  cleanup()
  resetStructuredAgentSessionStatusFeedsForTests()
})

it('names a moved chat from its own record when its saved tab title is empty', () => {
  render(
    <WslMovedChatRow
      chat={{
        id: 'tab-1',
        entityId: 'session-1',
        groupId: 'g1',
        worktreeId: 'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo',
        executionHostId: 'local',
        contentType: 'agent-session',
        label: '',
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: 0
      }}
      current={false}
      onOpen={() => {}}
    />
  )
  act(() =>
    host.emit?.({
      type: 'snapshot',
      sessions: [],
      namingActiveSessionIds: [],
      conversationNames: [
        { sessionId: 'session-1', conversationName: 'Fix the login form', agent: 'claude' }
      ]
    })
  )

  expect(screen.getByTestId('wsl-moved-chat').textContent).toBe('Fix the login form')
})
