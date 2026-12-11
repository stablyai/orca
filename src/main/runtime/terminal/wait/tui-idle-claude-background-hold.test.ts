import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import { evaluateHookTurn, readTuiIdleHookTurn } from './tui-idle-hook-lane'

const NOW = 1_800_000_000_000
const PANE = 'tab-1:11111111-1111-4111-8111-111111111111'

/** A Claude turn ended while a background shell it started keeps running. */
const held = {
  paneKey: PANE,
  connectionId: null,
  receivedAt: NOW,
  evidenceObservedAt: NOW,
  stateStartedAt: NOW - 5_000,
  state: 'working' as const,
  workingMode: 'monitoring' as const,
  mainAgent: { state: 'done' as const, stateStartedAt: NOW },
  prompt: 'Watch Slack',
  agentType: 'claude' as const,
  launchToken: 'tok'
}

function verdict(row: typeof held & Record<string, unknown>, lastInputAt?: number) {
  return evaluateHookTurn('claude', () =>
    readTuiIdleHookTurn({
      agent: 'claude',
      handles: [],
      paneKeys: [PANE],
      hookRows: [row],
      launchToken: 'tok',
      lastInputAt,
      resolveBlockedText: () => null
    })
  )
}

describe('a Claude pane held only by background shells', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('takes input, even once its hold outlives the freshness window', () => {
    expect(verdict(held)).toEqual({ kind: 'ready-weak' })
    const aged = NOW - AGENT_STATUS_STALE_AFTER_MS - 60_000
    expect(verdict({ ...held, receivedAt: aged, evidenceObservedAt: aged })).toEqual({
      kind: 'ready-weak'
    })
  })

  it('never speaks for a turn input may have started, even when replayed after it', () => {
    expect(verdict(held, NOW + 1)).toBeNull()
    // A reconnect replay arrives late but keeps the earlier evidence time.
    expect(verdict({ ...held, receivedAt: NOW + 2, evidenceObservedAt: NOW }, NOW + 1)).toBeNull()
  })
})
