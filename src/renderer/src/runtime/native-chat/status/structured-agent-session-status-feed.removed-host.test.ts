// Removing a server left every chat summary and name it had sent in memory for the app's lifetime.
import { afterEach, expect, it, vi } from 'vitest'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../../../../shared/agent-session/agent-session-wire'

const mocks = vi.hoisted(() => ({
  send: (_event: AgentSessionStatusEvent): void => {}
}))
vi.mock('../../rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: async () => true
}))
vi.mock('../requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSessionStatus: async (
    _target: unknown,
    onEvent: (event: AgentSessionStatusEvent) => void
  ) => {
    mocks.send = onEvent
    return { unsubscribe: () => {} }
  }
}))

const { getStructuredAgentSessionStatusFeed, resetStructuredAgentSessionStatusFeedsForTests } =
  await import('./structured-agent-session-status-feed')
const { replaceRuntimeEnvironmentRevisions } =
  await import('../../rpc/environment-revisions/runtime-environment-revision')

const chat = (sessionId: string): AgentSessionStatusSummary => ({
  sessionId,
  workspaceId: 'workspace',
  agent: 'claude',
  status: 'idle',
  latestPrompt: 'hello',
  updatedAt: 1,
  conversationName: `Name of ${sessionId}`,
  runtimePermission: null
})

afterEach(() => {
  resetStructuredAgentSessionStatusFeedsForTests()
  replaceRuntimeEnvironmentRevisions([])
})

it('empties a removed host once unread, and keeps the rows of a host paired again under its id', async () => {
  const feed = getStructuredAgentSessionStatusFeed({ kind: 'environment', environmentId: 'env' })
  const held = () => [[...feed.getSnapshot().keys()], [...feed.getNamingSnapshot().keys()]]
  const open = async (sessionId: string) => {
    const release = feed.activate()
    await vi.waitFor(() => {
      mocks.send({ type: 'snapshot', sessions: [chat(sessionId)] })
      expect(feed.getSnapshot().has(sessionId)).toBe(true)
    })
    return release
  }
  replaceRuntimeEnvironmentRevisions([{ id: 'env', createdAt: 1 }])
  const release = await open('old')
  replaceRuntimeEnvironmentRevisions([])
  expect(held()).toEqual([['old'], ['old']])
  release()
  expect(held()).toEqual([[], []])

  replaceRuntimeEnvironmentRevisions([{ id: 'env', createdAt: 2 }])
  const releaseAgain = await open('new')
  releaseAgain()
  expect(held()).toEqual([['new'], ['new']])
})
