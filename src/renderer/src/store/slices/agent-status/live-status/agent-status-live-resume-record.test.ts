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

const liveModel = () => useAppStore.getState().agentStatusByPaneKey.get(paneKey)?.model

const obs = (origin: 'hook' | 'osc', at: number) => ({
  origin,
  authorityId: 'a',
  incarnation: 0,
  revision: at,
  observedAt: at
})

const putStatus = (
  payload: Partial<Parameters<ReturnType<typeof useAppStore.getState>['setAgentStatus']>[1]>,
  updatedAt: number,
  providerSession?: typeof session
) =>
  useAppStore
    .getState()
    .setAgentStatus(
      paneKey,
      { state: 'done', prompt: '', agentType: 'claude', ...payload },
      undefined,
      { updatedAt },
      routing,
      providerSession ? { providerSession } : undefined
    )

it('clears stale model on done-to-working switch while keeping turns and OSC boundaries', () => {
  const other = { key: 'session_id' as const, id: '33333333-3333-4333-8333-333333333333' }
  putStatus({ prompt: 'hi', model: 'claude-opus-4-6' }, 3000, session)
  putStatus({ state: 'working', prompt: 't2' }, 3100, session)
  expect(liveModel()).toBe('claude-opus-4-6')
  putStatus({ sessionBoundary: true, observation: obs('osc', 3200) }, 3200)
  expect(liveModel()).toBe('claude-opus-4-6')
  putStatus({ prompt: 'hi' }, 3300, session)
  putStatus({ state: 'working', prompt: 'new' }, 3400, other)
  expect(liveModel()).toBeUndefined()
})

it('clears stale model on new-session boundaries while keeping confirmed same-session ones', () => {
  putStatus({ prompt: 'hi', model: 'claude-opus-4-6' }, 3000, session)
  putStatus({ sessionBoundary: true, observation: obs('hook', 3100) }, 3100, session)
  expect(liveModel()).toBe('claude-opus-4-6')
  putStatus({ sessionBoundary: true, hasEarlierTurns: true }, 3200)
  expect(liveModel()).toBe('claude-opus-4-6')
  putStatus({ sessionBoundary: true, observation: obs('hook', 3300) }, 3300)
  expect(liveModel()).toBeUndefined()
})
