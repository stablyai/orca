import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { getTerminalTabActivityFlags } from './terminal-tab-activity-status'

const OLD = 1_000
const NOW = OLD + AGENT_STATUS_STALE_AFTER_MS + 1
const LEAF_ID = '00000000-0000-4000-8000-000000000001'
const PANE_KEY = `tab-1:${LEAF_ID}`

function entry(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    paneKey: PANE_KEY,
    state: 'waiting',
    prompt: '',
    updatedAt: OLD,
    stateStartedAt: OLD,
    stateHistory: [],
    ...overrides
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('terminal tab activity flags', () => {
  it('keeps a waiting live-PTY pane in the permission flags past the age gate', () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const rows = new Map([[PANE_KEY, entry()]])
    const flags = getTerminalTabActivityFlags(rows, 1, { 'tab-1': ['pty-1'] }).get('tab-1')
    expect(flags?.hasPermission).toBe(true)
    expect(flags?.paneIds.has(LEAF_ID)).toBe(true)
    expect(flags?.stalePaneIds.size).toBe(0)
  })

  it('marks the same row stale when its PTY is gone and invalidates the cached flags', () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const rows = new Map([[PANE_KEY, entry()]])
    const livePtys = { 'tab-1': ['pty-1'] }
    expect(getTerminalTabActivityFlags(rows, 1, livePtys).get('tab-1')?.hasPermission).toBe(true)
    const stale = getTerminalTabActivityFlags(rows, 1, { 'tab-1': [] }).get('tab-1')
    expect(stale?.hasPermission).toBe(false)
    expect(stale?.paneIds.size).toBe(0)
    expect(stale?.stalePaneIds.has(LEAF_ID)).toBe(true)
  })

  it('still ages out a working pane with a live PTY', () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const rows = new Map([[PANE_KEY, entry({ state: 'working' })]])
    const flags = getTerminalTabActivityFlags(rows, 1, { 'tab-1': ['pty-1'] }).get('tab-1')
    expect(flags?.hasLiveWorking).toBe(false)
    expect(flags?.stalePaneIds.has(LEAF_ID)).toBe(true)
  })
})
