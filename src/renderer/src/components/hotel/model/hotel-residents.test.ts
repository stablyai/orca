import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { buildHotelResidents, type HotelSourceSession } from './hotel-residents'
import { retainUnavailableHostResidents } from './hotel-host-retention'
import { hotelSubagentState } from './hotel-resident-state'

const NOW = 1_000_000_000

function entry(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    state: 'done',
    prompt: 'fix the build',
    updatedAt: NOW - 1000,
    stateStartedAt: NOW - 1000,
    paneKey: 'tab-1:leaf-1',
    stateHistory: [],
    ...overrides
  }
}

function source(overrides: Partial<HotelSourceSession> = {}): HotelSourceSession {
  return {
    paneKey: 'tab-1:leaf-1',
    hostId: 'local',
    hostAvailable: true,
    projectId: 'repo-1',
    projectName: 'orca',
    worktreeId: 'wt-1',
    worktreeName: 'main',
    workspaceKind: 'worktree',
    tabId: 'tab-1',
    leafId: 'leaf-1',
    agentType: 'claude',
    rowState: 'done',
    task: '',
    entry: entry(),
    chatSessionId: null,
    hasLivePty: true,
    subagents: [],
    ...overrides
  }
}

describe('buildHotelResidents', () => {
  it('collapses panes of one session per host and keeps hosts and bot sessions apart', () => {
    const shared = entry({ orcaSessionId: 'session-a' })
    const residents = buildHotelResidents(
      [
        source({ paneKey: 'tab-1:leaf-1', entry: shared }),
        source({ paneKey: 'tab-2:leaf-2', tabId: 'tab-2', entry: shared }),
        source({ paneKey: 'tab-1:leaf-1', hostId: 'runtime:env-1', entry: shared }),
        source({
          paneKey: 'tab-3:leaf-3',
          entry: entry({ orcaSessionId: 'bot-chat-1' }),
          bot: { id: 'bot-1', name: 'Reviewer' }
        }),
        source({
          paneKey: 'tab-4:leaf-4',
          entry: entry({ orcaSessionId: 'bot-chat-2' }),
          bot: { id: 'bot-1', name: 'Reviewer' }
        })
      ],
      NOW
    )
    expect(residents.map((resident) => [resident.key, resident.paneCount])).toEqual([
      ['local|session:session-a', 2],
      ['runtime:env-1|session:session-a', 1],
      ['local|session:bot-chat-1', 1],
      ['local|session:bot-chat-2', 1]
    ])
    expect(residents.filter((resident) => resident.bot?.id === 'bot-1')).toHaveLength(2)
  })

  it('claims a state only from current evidence', () => {
    const stateOf = (overrides: Partial<HotelSourceSession>) =>
      buildHotelResidents([source(overrides)], NOW).map((r) => [r.state, r.reason])[0]
    // A finished turn is idle only while the session is still open.
    expect(stateOf({ hasLivePty: true })).toEqual(['idle', 'finished-turn'])
    expect(stateOf({ hasLivePty: false })).toEqual(['unknown', 'not-live'])
    expect(stateOf({ entry: entry({ interrupted: true }), hasLivePty: false })).toEqual([
      'unknown',
      'not-live'
    ])
    expect(stateOf({ entry: entry({ sessionBoundary: true }), hasLivePty: true })).toEqual([
      'idle',
      'finished-turn'
    ])
    expect(
      stateOf({
        chatSessionId: 'chat-1',
        hasLivePty: false,
        entry: entry({ structuredHostOwned: true })
      })
    ).toEqual(['idle', 'finished-turn'])
    expect(stateOf({ chatSessionId: 'chat-1', hasLivePty: false })).toEqual(['unknown', 'not-live'])
    // Silence past the freshness window proves nothing.
    expect(
      stateOf({ entry: entry({ state: 'working', updatedAt: NOW - 31 * 60 * 1000 }) })
    ).toEqual(['unknown', 'stale'])
    expect(stateOf({ entry: entry({ state: 'working', restoredUnconfirmed: true }) })).toEqual([
      'unknown',
      'unconfirmed'
    ])
    expect(stateOf({ entry: entry({ state: 'working' }), hostAvailable: false })).toEqual([
      'unknown',
      'disconnected'
    ])
    expect(stateOf({ entry: entry({ state: 'waiting' }) })).toEqual(['needs-you', 'awaiting-input'])
    expect(stateOf({ entry: entry({ state: 'blocked' }) })).toEqual(['needs-you', 'blocked'])
    // Background work alone is work, not a wait.
    expect(stateOf({ entry: entry({ state: 'working', workingMode: 'monitoring' }) })).toEqual([
      'working',
      'background-work'
    ])
    expect(
      stateOf({
        entry: entry({
          state: 'working',
          workingMode: 'monitoring',
          mainAgent: { state: 'done', outcome: 'success', stateStartedAt: NOW - 500 },
          children: [
            {
              id: 'child-1',
              kind: 'command',
              state: 'working',
              membership: 'live',
              firstObservedAt: NOW - 400,
              observedAt: NOW - 100,
              stoppable: true,
              invocation: { invocationId: 'inv-1', generation: 1 }
            }
          ]
        })
      })
    ).toEqual(['waiting-external', 'background-wait'])
  })

  it('admits only live agent-kind subagents, beside their parent', () => {
    const residents = buildHotelResidents(
      [
        source({
          entry: entry({ orcaSessionId: 'lead', state: 'working' }),
          subagents: [
            { id: 'a', name: 'tests', kind: 'agent', displayState: 'working', settled: false },
            { id: 'b', name: 'owner', kind: 'agent', displayState: 'monitoring', settled: true },
            { id: 'c', name: 'npm test', kind: 'command', displayState: 'working', settled: false }
          ]
        })
      ],
      NOW
    )
    expect(residents.map((resident) => [resident.key, resident.kind, resident.parentKey])).toEqual([
      ['local|session:lead', 'session', undefined],
      ['local|session:lead|sub:a', 'subagent', 'local|session:lead']
    ])
  })

  it('never shows a child working beneath a stale or unverifiable parent, and keeps it as unknown', () => {
    const working = { kind: 'agent', displayState: 'working', settled: false } as const
    const stateOf = (parent: Partial<HotelSourceSession>) =>
      buildHotelResidents(
        [source({ ...parent, subagents: [{ id: 'a', name: 'tests', ...working }] })],
        NOW
      ).map((resident) => [resident.kind, resident.state, resident.reason])
    // The supervisor's repro: connected host, hour-old working parent, unverifiable child observation.
    expect(
      stateOf({
        entry: entry({
          state: 'working',
          updatedAt: NOW - 60 * 60 * 1000,
          stateStartedAt: NOW - 60 * 60 * 1000,
          subagentObservation: 'unverifiable'
        })
      })
    ).toEqual([
      ['session', 'unknown', 'stale'],
      ['subagent', 'unknown', 'stale']
    ])
    // A fresh parent whose host cannot currently observe its children.
    expect(
      stateOf({ entry: entry({ state: 'working', subagentObservation: 'unverifiable' }) })
    ).toEqual([
      ['session', 'working', 'working'],
      ['subagent', 'unknown', 'stale']
    ])
    // Host gone: both unknown, the child not dropped.
    expect(stateOf({ hostAvailable: false, entry: entry({ state: 'working' }) })).toEqual([
      ['session', 'unknown', 'disconnected'],
      ['subagent', 'unknown', 'disconnected']
    ])
    // Fresh and observable: the child's own claim stands.
    expect(stateOf({ entry: entry({ state: 'working', subagentObservation: 'live' }) })).toEqual([
      ['session', 'working', 'working'],
      ['subagent', 'working', 'working']
    ])
  })

  it('treats an idle child under unverifiable observation as unknown too', () => {
    const idleChild = {
      id: 'a',
      name: 'tests',
      kind: 'agent',
      displayState: 'idle',
      settled: false
    } as const
    const stateOf = (parent: Partial<HotelSourceSession>) =>
      buildHotelResidents([source({ ...parent, subagents: [idleChild] })], NOW).map((resident) => [
        resident.kind,
        resident.state,
        resident.reason
      ])
    // The supervisor's case: fresh working parent, observation unverifiable, idle unsettled child.
    expect(
      hotelSubagentState(idleChild, {
        state: { state: 'working', reason: 'working' },
        observation: 'unverifiable'
      })
    ).toEqual({ state: 'unknown', reason: 'stale' })
    // The same through the inventory: the fresh parent keeps its own claim, the child does not.
    expect(
      stateOf({ entry: entry({ state: 'working', subagentObservation: 'unverifiable' }) })
    ).toEqual([
      ['session', 'working', 'working'],
      ['subagent', 'unknown', 'stale']
    ])
    // Only live observation lets an idle child read as idle.
    expect(stateOf({ entry: entry({ state: 'working', subagentObservation: 'live' }) })).toEqual([
      ['session', 'working', 'working'],
      ['subagent', 'idle', 'finished-turn']
    ])
  })
})

describe('retainUnavailableHostResidents', () => {
  it('keeps an unavailable host’s last residents as unknown and refreshes answering hosts', () => {
    const [remote] = buildHotelResidents(
      [source({ hostId: 'runtime:env-1', entry: entry({ orcaSessionId: 'r', state: 'working' }) })],
      NOW
    )
    const observed = retainUnavailableHostResidents({
      current: [remote],
      snapshots: new Map(),
      hosts: new Map([['runtime:env-1', true]]),
      now: NOW
    })
    const lost = retainUnavailableHostResidents({
      current: [],
      snapshots: observed.snapshots,
      hosts: new Map([['runtime:env-1', false]]),
      now: NOW + 5000
    })
    expect(lost.residents.map((r) => [r.key, r.state, r.retainedSince])).toEqual([
      ['runtime:env-1|session:r', 'unknown', NOW]
    ])
    const back = retainUnavailableHostResidents({
      current: [],
      snapshots: lost.snapshots,
      hosts: new Map([['runtime:env-1', true]]),
      now: NOW + 9000
    })
    expect(back.residents).toEqual([])
  })
})
