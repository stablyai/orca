import { expect, it } from 'vitest'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { isWindowlessAgentUnread } from '#shared/agent-status/presentation/agent-turn-unread'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { AcceptedAgentStatuses } from '../status-ownership/accepted-agent-statuses'
import type { AppState } from '../../../types'
import type { AgentStatusRuntime } from '../status-ownership/agent-status-runtime'
import { createAgentStatusCleanupActions } from './agent-status-cleanup-actions'

const paneKey = makePaneKey('tab-a', '11111111-1111-4111-8111-111111111111')
const marks = { acknowledged: 200, clearedAt: 300, manualUnread: 100 }

function entry(state: AgentStatusEntry['state'], at: number): AgentStatusEntry {
  return {
    paneKey,
    state,
    prompt: 'Finished',
    agentType: 'codex',
    updatedAt: at,
    stateStartedAt: at,
    stateHistory: []
  }
}

function setup(hasRow: boolean) {
  let state = {
    agentStatusByPaneKey: new AcceptedAgentStatuses(
      new Map(hasRow ? [[paneKey, entry('done', 150)]] : [])
    ),
    agentLaunchConfigByPaneKey: {},
    migrationUnsupportedByPtyId: {},
    acknowledgedAgentsByPaneKey: { [paneKey]: marks.acknowledged },
    activityClearedAtByPaneKey: { [paneKey]: marks.clearedAt },
    manuallyUnreadTurnsByPaneKey: { [paneKey]: marks.manualUnread },
    agentStatusEpoch: 0,
    sortEpoch: 0
  } as unknown as AppState
  const runtime = {
    get: () => state,
    set: (update: unknown) => {
      const next = typeof update === 'function' ? update(state, new Set<string>()) : update
      state = { ...state, ...(next as object) } as AppState
    },
    freshness: { scheduleDeferred: () => {} }
  } as unknown as AgentStatusRuntime
  return { actions: createAgentStatusCleanupActions(runtime), getState: () => state }
}

it('keeps terminal read marks when a done row clears, with or without a live row', () => {
  for (const hasRow of [true, false]) {
    const { actions, getState } = setup(hasRow)
    actions.removeAgentStatus(paneKey)

    expect(getState().agentStatusByPaneKey.has(paneKey)).toBe(false)
    expect(getState().acknowledgedAgentsByPaneKey).toEqual({ [paneKey]: marks.acknowledged })
    expect(getState().activityClearedAtByPaneKey).toEqual({ [paneKey]: marks.clearedAt })
    expect(getState().manuallyUnreadTurnsByPaneKey).toEqual({ [paneKey]: marks.manualUnread })
  }
})

it('keeps the cleared completion read and reports a later completion unread', () => {
  const { actions, getState } = setup(true)
  actions.removeAgentStatus(paneKey)
  const state = getState()

  expect(isWindowlessAgentUnread(entry('done', 150), state, paneKey)).toBe(false)
  expect(isWindowlessAgentUnread(entry('done', 400), state, paneKey)).toBe(true)
  expect(isWindowlessAgentUnread(entry('working', 400), state, paneKey)).toBe(false)
})

it('still drops terminal marks when the tab itself is swept', () => {
  const { actions, getState } = setup(true)
  actions.removeAgentStatusByTabPrefix('tab-a')

  const state = getState()
  expect(state.acknowledgedAgentsByPaneKey).toEqual({})
  expect(state.activityClearedAtByPaneKey).toEqual({})
  expect(state.manuallyUnreadTurnsByPaneKey).toEqual({})
})
