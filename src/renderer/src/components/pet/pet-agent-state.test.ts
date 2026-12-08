import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { createPetBaseAnimationSelector, selectPetAnimationName } from './pet-agent-state'

const NOW = 10_000

function done(paneKey: string, overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    state: 'done',
    prompt: '',
    updatedAt: NOW,
    stateStartedAt: NOW,
    paneKey,
    stateHistory: [],
    ...overrides
  }
}

function select(entries: AgentStatusEntry[], acknowledgedAgentsByPaneKey: Record<string, number>) {
  return selectPetAnimationName({
    entries,
    acknowledgedAgentsByPaneKey,
    dragging: false,
    dragAnimation: null,
    hovering: false,
    now: NOW,
    staleAfterMs: 1_000
  })
}

describe('selectPetAnimationName acknowledgement', () => {
  it('plays review only for finished turns the user has not acknowledged', () => {
    expect(select([done('a')], {})).toBe('review')
    expect(select([done('a')], { a: NOW - 1 })).toBe('review')
    expect(select([done('a')], { b: NOW })).toBe('review')
    expect(select([done('a')], { a: NOW })).toBe('idle')
    expect(select([done('a'), done('b')], { a: NOW })).toBe('review')
  })

  it('reads a session boundary as the acknowledged turn it restates', () => {
    const boundary = done('a', {
      sessionBoundary: true,
      stateHistory: [{ state: 'done', prompt: '', startedAt: NOW - 500 }]
    })
    expect(select([boundary], { a: NOW - 500 })).toBe('idle')
    expect(select([boundary], {})).toBe('review')
  })
})

describe('createPetBaseAnimationSelector', () => {
  it('memoizes scalar animation and skips map iteration on unrelated updates', () => {
    let now = NOW
    const selector = createPetBaseAnimationSelector(() => now, 1_000)
    const workingEntry: AgentStatusEntry = {
      state: 'working',
      prompt: 'working',
      updatedAt: NOW,
      stateStartedAt: NOW,
      paneKey: 'w1',
      stateHistory: []
    }
    const statuses = new Map<string, AgentStatusEntry>([['w1', workingEntry]])
    const valuesSpy = vi.spyOn(statuses, 'values')
    const acks = {}

    expect(
      selector({
        agentStatusByPaneKey: statuses,
        acknowledgedAgentsByPaneKey: acks,
        agentStatusEpoch: 1
      })
    ).toBe('running')
    expect(valuesSpy).toHaveBeenCalledTimes(1)

    // Same references -> O(1) cache hit, no iteration
    expect(
      selector({
        agentStatusByPaneKey: statuses,
        acknowledgedAgentsByPaneKey: acks,
        agentStatusEpoch: 1
      })
    ).toBe('running')
    expect(valuesSpy).toHaveBeenCalledTimes(1)

    // Ack change while running cannot alter animation -> no iteration
    expect(
      selector({
        agentStatusByPaneKey: statuses,
        acknowledgedAgentsByPaneKey: { other: NOW },
        agentStatusEpoch: 1
      })
    ).toBe('running')
    expect(valuesSpy).toHaveBeenCalledTimes(1)

    // New map identity with an unrelated pane update still resolves to the identical scalar 'running'
    const nextStatuses = new Map<string, AgentStatusEntry>([
      ['w1', workingEntry],
      ['d2', done('d2')]
    ])
    expect(
      selector({
        agentStatusByPaneKey: nextStatuses,
        acknowledgedAgentsByPaneKey: { other: NOW },
        agentStatusEpoch: 1
      })
    ).toBe('running')

    // Epoch advance past stale threshold expires running -> idle
    now = NOW + 2_000
    expect(
      selector({
        agentStatusByPaneKey: nextStatuses,
        acknowledgedAgentsByPaneKey: { other: NOW },
        agentStatusEpoch: 2
      })
    ).toBe('idle')
    expect(valuesSpy).toHaveBeenCalledTimes(1)
  })

  it('recomputes review -> idle when a done pane is acknowledged', () => {
    const selector = createPetBaseAnimationSelector(() => NOW, 1_000)
    const statuses = new Map<string, AgentStatusEntry>([['d1', done('d1')]])

    expect(
      selector({
        agentStatusByPaneKey: statuses,
        acknowledgedAgentsByPaneKey: {},
        agentStatusEpoch: 1
      })
    ).toBe('review')

    expect(
      selector({
        agentStatusByPaneKey: statuses,
        acknowledgedAgentsByPaneKey: { d1: NOW },
        agentStatusEpoch: 1
      })
    ).toBe('idle')
  })
})
