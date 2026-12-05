import { beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'

const paneKey = 'tab-a:22222222-2222-4222-8222-222222222222'
const routing = { tabId: 'tab-a', worktreeId: 'wt-a' }
const session = { key: 'session_id' as const, id: '11111111-1111-4111-8111-111111111111' }

const recordedSession = (): string | undefined =>
  useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]?.providerSession.id

beforeEach(() => {
  useAppStore.setState({
    tabsByWorktree: { 'wt-a': [makeTab({ id: 'tab-a', worktreeId: 'wt-a' })] }
  })
  useAppStore
    .getState()
    .setAgentStatus(
      paneKey,
      { state: 'done', prompt: 'hi', agentType: 'claude' },
      undefined,
      { updatedAt: 2000, turnStartedAt: 1000 },
      routing,
      { providerSession: session }
    )
  // The live row goes; the pane's resume record and conversation stay.
  useAppStore.getState().dropAgentStatus(paneKey)
})

it("keeps the record through the same conversation's sessionless done", () => {
  useAppStore
    .getState()
    .setAgentStatus(
      paneKey,
      { state: 'done', prompt: 'hi', agentType: 'claude' },
      undefined,
      { updatedAt: 3000, turnStartedAt: 1000 },
      routing
    )
  expect(recordedSession()).toBe(session.id)
})

it('clears the record when a sessionless done starts a new conversation', () => {
  useAppStore
    .getState()
    .setAgentStatus(
      paneKey,
      { state: 'done', prompt: 'next', agentType: 'claude' },
      undefined,
      { updatedAt: 5000, turnStartedAt: 4000 },
      routing
    )
  expect(recordedSession()).toBeUndefined()
})
