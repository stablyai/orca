import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  getTerminalTabActivityFlags,
  resolveTerminalTabActivityStatus
} from './terminal-tab-activity-status'

const NOW = 10_000_000_000
const TAB_ID = 'tab-1'
const LEAF_ID = '00000000-0000-4000-8000-000000000001'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`
const TAB = { id: TAB_ID, title: 'Terminal' }

function entry(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    state: 'waiting',
    prompt: '',
    updatedAt: NOW,
    stateStartedAt: NOW,
    paneKey: PANE_KEY,
    stateHistory: [],
    ...overrides
  }
}

function flagsFor(statusEntry: AgentStatusEntry) {
  const entries = new Map<string, AgentStatusEntry>([[PANE_KEY, statusEntry]])
  return {
    entries,
    flags: getTerminalTabActivityFlags(entries, 1).get(TAB_ID)
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('getTerminalTabActivityFlags freshness', () => {
  // Guards #71156: an open AskUserQuestion/permission produces no hook events while it waits,
  // so its waiting badge must outlive the generic 30-minute stale window.
  it.each(['waiting', 'blocked'] as const)(
    'keeps the %s badge alive past the stale window',
    (state) => {
      const staleAt = NOW - AGENT_STATUS_STALE_AFTER_MS - 60_000
      const { entries, flags } = flagsFor(
        entry({ state, updatedAt: staleAt, stateStartedAt: staleAt, interactivePrompt: '{}' })
      )

      expect(flags?.hasPermission).toBe(true)
      expect(flags?.paneIds.has(LEAF_ID)).toBe(true)
      expect(flags?.stalePaneIds.has(LEAF_ID)).toBe(false)
      expect(
        resolveTerminalTabActivityStatus({
          tab: TAB,
          agentStatusByPaneKey: entries,
          agentStatusEpoch: 1
        })
      ).toBe('permission')
    }
  )

  it('still stales abandoned working rows past the stale window', () => {
    const staleAt = NOW - AGENT_STATUS_STALE_AFTER_MS - 60_000
    const { flags } = flagsFor(
      entry({ state: 'working', updatedAt: staleAt, stateStartedAt: staleAt })
    )

    expect(flags?.hasLiveWorking).toBe(false)
    expect(flags?.paneIds.has(LEAF_ID)).toBe(false)
    expect(flags?.stalePaneIds.has(LEAF_ID)).toBe(true)
  })

  it('keeps a fresh waiting badge', () => {
    const { flags } = flagsFor(
      entry({ state: 'waiting', updatedAt: NOW - 1_000, stateStartedAt: NOW - 1_000 })
    )

    expect(flags?.hasPermission).toBe(true)
    expect(flags?.stalePaneIds.has(LEAF_ID)).toBe(false)
  })
})
