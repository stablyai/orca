// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AgentStatusEntry } from '../../../shared/agent-status/contracts/agent-status-types'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../shared/agent-status/contracts/agent-status-freshness'
import { createFreshnessScheduler } from '@/store/slices/agent-status/status-ownership/agent-status-freshness-scheduler'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'

const initialEntries = acceptedAgentStatuses()
const initialSettings: GlobalSettings = {
  ...getDefaultSettings('/tmp'),
  holdQuitWhileAgentsWork: 'while-working'
}
const store = createStore(() => ({
  settings: initialSettings,
  agentStatusByPaneKey: initialEntries,
  agentStatusEpoch: 0
}))
vi.mock('@/store', () => ({ useAppStore: store }))
const { useHoldQuitActivity } = await import('./use-hold-quit-activity')
const originalApi = window.api
afterEach(() => {
  cleanup()
  window.api = originalApi
  vi.useRealTimers()
})

it('publishes silent remote expiry through the existing status scheduler without new polling', () => {
  vi.useFakeTimers()
  const publish = vi.fn()
  Object.assign(window, {
    api: {
      platform: { get: () => ({ platform: 'darwin' }) },
      ui: { setHoldQuitActivity: publish }
    }
  })
  const now = Date.now()
  const remote: AgentStatusEntry = {
    paneKey: 'remote',
    state: 'working',
    prompt: 'Remote turn',
    updatedAt: now + 500_000,
    mirroredEvidenceReceivedAt: now,
    stateStartedAt: now,
    stateHistory: []
  }
  const entries = acceptedAgentStatuses([['remote', remote]])
  store.setState({
    settings: { ...getDefaultSettings('/tmp'), holdQuitWhileAgentsWork: 'while-working' },
    agentStatusByPaneKey: entries,
    agentStatusEpoch: 0
  })
  const scheduler = createFreshnessScheduler({
    getStatusEntries: () => store.getState().agentStatusByPaneKey,
    bumpEpochs: () => store.setState((state) => ({ agentStatusEpoch: state.agentStatusEpoch + 1 }))
  })
  renderHook(useHoldQuitActivity)
  scheduler.schedule()
  expect(publish).toHaveBeenLastCalledWith(true)
  act(() => {
    store.setState({
      settings: { ...getDefaultSettings('/tmp'), holdQuitWhileAgentsWork: 'always' }
    })
  })
  expect(publish).toHaveBeenLastCalledWith(true)
  act(() => {
    store.setState({
      settings: { ...getDefaultSettings('/tmp'), holdQuitWhileAgentsWork: 'off' }
    })
  })
  expect(publish).toHaveBeenLastCalledWith(false)
  act(() => {
    store.setState({
      settings: { ...getDefaultSettings('/tmp'), holdQuitWhileAgentsWork: 'while-working' }
    })
  })
  expect(publish).toHaveBeenLastCalledWith(true)
  act(() => vi.advanceTimersByTime(AGENT_STATUS_STALE_AFTER_MS + 1))
  expect(store.getState().agentStatusByPaneKey).toBe(entries)
  expect(publish).toHaveBeenLastCalledWith(false)
  scheduler.dispose()
})
