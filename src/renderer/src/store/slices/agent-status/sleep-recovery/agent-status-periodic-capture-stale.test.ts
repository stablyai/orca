import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { acceptedAgentStatuses } from '../status-ownership/accepted-agent-statuses'

const NOW = 1_767_225_600_000
const MINUTE = 60_000
const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'

function storeWithStatus(
  minutesQuiet: number,
  worktreeIdWithTab: string | null
): ReturnType<typeof createTestStore> {
  const at = NOW - minutesQuiet * MINUTE
  const entry: AgentStatusEntry = {
    state: 'working',
    prompt: 'finish the task',
    updatedAt: at,
    stateStartedAt: at,
    stateHistory: [],
    agentType: 'claude',
    paneKey: PANE_KEY,
    worktreeId: 'wt-1',
    providerSession: { key: 'session_id', id: 'sess-1' }
  }
  const store = createTestStore()
  store.setState({
    agentStatusByPaneKey: acceptedAgentStatuses([[PANE_KEY, entry]]),
    tabsByWorktree: worktreeIdWithTab
      ? {
          [worktreeIdWithTab]: [
            {
              id: 'tab-1',
              ptyId: null,
              worktreeId: worktreeIdWithTab,
              title: 'Claude',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 1
            }
          ]
        }
      : {}
  })
  return store
}

describe('periodic capture of a quiet agent', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not restore the record of a stale status whose tab is gone (#23391)', () => {
    const store = storeWithStatus(31, null)

    store.getState().captureAllSleepingAgentSessions('periodic')

    expect(store.getState().sleepingAgentSessionsByPaneKey).toEqual({})
  })

  it.each([
    ['a stale status whose tab is open', 31, 'wt-1'],
    ['a stale status whose tab moved to another workspace', 31, 'wt-2'],
    ['a fresh status whose tab has not arrived yet', 1, null]
  ])('still records %s', (_case, minutesQuiet, worktreeIdWithTab) => {
    const store = storeWithStatus(minutesQuiet, worktreeIdWithTab)

    store.getState().captureAllSleepingAgentSessions('periodic')

    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toMatchObject({
      providerSession: { key: 'session_id', id: 'sess-1' },
      origin: 'live'
    })
  })

  it('keeps the record a pane already has when its status goes stale', () => {
    const store = storeWithStatus(1, null)
    store.getState().captureAllSleepingAgentSessions('periodic')
    const captured = store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]

    vi.setSystemTime(NOW + 31 * MINUTE)
    store.getState().captureAllSleepingAgentSessions('periodic')

    expect(captured).toBeDefined()
    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBe(captured)
  })
})
