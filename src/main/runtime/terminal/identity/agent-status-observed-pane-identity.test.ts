import { describe, expect, it } from 'vitest'
import {
  AgentStatusObservedPaneIdentities,
  AgentStatusObservedPaneIdentityCapture
} from './agent-status-observed-pane-identity'
import {
  matchesHookStatusClear,
  resumeStatusFromHookRow,
  type TrackedHookStatus
} from '../stop/hook-status-resume-records'
import { toAgentStatusIpcPayload } from '../../../agent-hooks/server/server-status-identity'
import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/server-types'

function makeEnrichedStatus(
  overrides: Partial<EnrichedAgentHookEventPayload>
): EnrichedAgentHookEventPayload {
  return {
    paneKey: 'tab-1::leaf-1',
    worktreeId: 'repo::/wt',
    connectionId: null,
    receivedAt: 1000,
    stateStartedAt: 1000,
    payload: {
      agentType: 'claude',
      state: 'working',
      prompt: 'fix bug'
    },
    ...overrides
  }
}

function replayThroughResume(capture: AgentStatusObservedPaneIdentityCapture): {
  replayedSessionIds: (string | undefined)[]
  lastSessionId: string | undefined
} {
  const previousByPane = new Map<string, TrackedHookStatus>()
  const replayedSessionIds: (string | undefined)[] = []
  capture.attach(
    {
      getAgentStatusTerminalHandleForPaneKey: () => undefined,
      getAgentStatusOrchestrationContextForPaneKey: () => undefined,
      getTerminalProcessIncarnation: () => null
    },
    (enriched) => {
      const row = toAgentStatusIpcPayload(enriched)
      const resume = resumeStatusFromHookRow(row, previousByPane.get(row.paneKey))
      if (resume) {
        previousByPane.set(row.paneKey, { ...resume, stateStartedAt: row.stateStartedAt })
        replayedSessionIds.push(resume.providerSession?.id)
      }
    },
    (clear) => {
      if ('paneKey' in clear) {
        const current = previousByPane.get(clear.paneKey)
        if (current && matchesHookStatusClear(current, clear)) {
          previousByPane.delete(clear.paneKey)
        }
      } else {
        for (const [paneKey, current] of previousByPane) {
          if (matchesHookStatusClear(current, clear)) {
            previousByPane.delete(paneKey)
          }
        }
      }
    }
  )
  return {
    replayedSessionIds,
    lastSessionId: replayedSessionIds.at(-1)
  }
}

describe('AgentStatusObservedPaneIdentityCapture', () => {
  it('replays startup transitions in order so providerSession survives a sessionless follow-up event', () => {
    const capture = new AgentStatusObservedPaneIdentityCapture(
      new AgentStatusObservedPaneIdentities()
    )

    capture.observe(
      makeEnrichedStatus({
        receivedAt: 1000,
        stateStartedAt: 1000,
        providerSession: { key: 'session_id', id: 'sess-123' },
        payload: { agentType: 'claude', state: 'working', prompt: 'fix bug' }
      })
    )
    capture.observe(
      makeEnrichedStatus({
        receivedAt: 2000,
        stateStartedAt: 2000,
        providerSession: undefined,
        payload: { agentType: 'claude', state: 'done', prompt: 'fix bug' }
      })
    )

    expect(replayThroughResume(capture).replayedSessionIds).toEqual(['sess-123', 'sess-123'])
  })

  it('preserves turn boundaries and clears in causal order during startup replay', () => {
    const capture = new AgentStatusObservedPaneIdentityCapture(
      new AgentStatusObservedPaneIdentities()
    )

    capture.observe(
      makeEnrichedStatus({
        receivedAt: 1000,
        stateStartedAt: 1000,
        providerSession: { key: 'session_id', id: 'sess-cleared' },
        payload: { agentType: 'claude', state: 'working', prompt: 'turn 1' }
      })
    )
    capture.observeClear({ paneKey: 'tab-1::leaf-1' })
    capture.observe(
      makeEnrichedStatus({
        receivedAt: 2000,
        stateStartedAt: 2000,
        providerSession: undefined,
        payload: { agentType: 'claude', state: 'working', prompt: 'turn 2' }
      })
    )

    expect(replayThroughResume(capture).replayedSessionIds).toEqual(['sess-cleared', undefined])
  })

  it('retains evicted resumable session across bursts of non-resumable startup events', () => {
    const capture = new AgentStatusObservedPaneIdentityCapture(
      new AgentStatusObservedPaneIdentities()
    )

    capture.observe(
      makeEnrichedStatus({
        receivedAt: 1000,
        stateStartedAt: 1000,
        providerSession: { key: 'session_id', id: 'sess-burst' },
        payload: { agentType: 'claude', state: 'working', prompt: 'turn 1' }
      })
    )
    for (let i = 0; i < 40; i += 1) {
      capture.observe(
        makeEnrichedStatus({
          receivedAt: 1100 + i,
          stateStartedAt: 1100 + i,
          providerSessionOnly: true,
          providerSession: { key: 'session_id', id: `meta-${i}` },
          payload: { agentType: 'claude', state: 'working', prompt: `meta-${i}` }
        })
      )
    }
    capture.observe(
      makeEnrichedStatus({
        receivedAt: 2000,
        stateStartedAt: 2000,
        providerSession: undefined,
        payload: { agentType: 'claude', state: 'done', prompt: 'turn 1' }
      })
    )

    expect(replayThroughResume(capture).replayedSessionIds).toEqual(['sess-burst', 'sess-burst'])
  })

  it('preserves conditional refused-resume semantics when followed by an unconditional drop or eviction', () => {
    const capture = new AgentStatusObservedPaneIdentityCapture(
      new AgentStatusObservedPaneIdentities()
    )

    capture.observe(
      makeEnrichedStatus({
        receivedAt: 1000,
        stateStartedAt: 1000,
        providerSession: { key: 'session_id', id: 'sess-live' },
        payload: { agentType: 'claude', state: 'working', prompt: 'turn 1' }
      })
    )
    capture.observeClear({
      paneKey: 'tab-1::leaf-1',
      refusedResume: {
        agent: 'claude',
        providerSession: { key: 'session_id', id: 'sess-other' },
        expectedStatus: { paneKey: 'tab-1::leaf-1', receivedAt: 1000, stateStartedAt: 1000 }
      }
    })
    capture.observeDrop('tab-1::leaf-1')
    capture.observe(
      makeEnrichedStatus({
        receivedAt: 2000,
        stateStartedAt: 2000,
        providerSession: undefined,
        payload: { agentType: 'claude', state: 'working', prompt: 'turn 2' }
      })
    )

    expect(replayThroughResume(capture).replayedSessionIds).toEqual(['sess-live', undefined])

    const evictionCapture = new AgentStatusObservedPaneIdentityCapture(
      new AgentStatusObservedPaneIdentities()
    )
    evictionCapture.observe(
      makeEnrichedStatus({
        receivedAt: 1000,
        stateStartedAt: 1000,
        connectionId: 'ssh-1',
        providerSession: { key: 'session_id', id: 'sess-keep' },
        payload: { agentType: 'claude', state: 'working', prompt: 'turn 1' }
      })
    )
    evictionCapture.observeClear({
      paneKey: 'tab-1::leaf-1',
      refusedResume: {
        agent: 'claude',
        providerSession: { key: 'session_id', id: 'sess-mismatch' },
        expectedStatus: { paneKey: 'tab-1::leaf-1', receivedAt: 1000, stateStartedAt: 1000 }
      }
    })
    for (let i = 0; i < 35; i += 1) {
      evictionCapture.observe(
        makeEnrichedStatus({
          receivedAt: 1100 + i,
          stateStartedAt: 1100 + i,
          connectionId: 'ssh-1',
          providerSessionOnly: true,
          providerSession: { key: 'session_id', id: `meta-${i}` }
        })
      )
    }
    evictionCapture.observe(
      makeEnrichedStatus({
        receivedAt: 2000,
        stateStartedAt: 2000,
        connectionId: 'ssh-1',
        providerSession: undefined,
        payload: { agentType: 'claude', state: 'done', prompt: 'turn 1' }
      })
    )

    expect(replayThroughResume(evictionCapture).replayedSessionIds).toEqual([
      'sess-keep',
      'sess-keep'
    ])
  })

  it('retains evicted session-boundary clears even when followed by a plain sessionless done', () => {
    const capture = new AgentStatusObservedPaneIdentityCapture(
      new AgentStatusObservedPaneIdentities()
    )

    capture.observe(
      makeEnrichedStatus({
        receivedAt: 1000,
        stateStartedAt: 1000,
        providerSession: undefined,
        payload: { agentType: 'codex', state: 'done', prompt: '', sessionBoundary: true }
      })
    )
    capture.observe(
      makeEnrichedStatus({
        receivedAt: 1001,
        stateStartedAt: 1001,
        providerSession: undefined,
        payload: { agentType: 'claude', state: 'done', prompt: '' }
      })
    )
    for (let i = 0; i < 35; i += 1) {
      capture.observe(
        makeEnrichedStatus({
          receivedAt: 1100 + i,
          stateStartedAt: 1100 + i,
          providerSessionOnly: true,
          providerSession: { key: 'session_id', id: `meta-${i}` }
        })
      )
    }

    const replayed: EnrichedAgentHookEventPayload[] = []
    capture.attach(
      {
        getAgentStatusTerminalHandleForPaneKey: () => undefined,
        getAgentStatusOrchestrationContextForPaneKey: () => undefined,
        getTerminalProcessIncarnation: () => null
      },
      (enriched) => replayed.push(enriched)
    )

    expect(replayed.some((event) => event.payload.sessionBoundary === true)).toBe(true)
  })

  it('preserves evicted durable resume writes across a startup drop while still preventing session inheritance', () => {
    const capture = new AgentStatusObservedPaneIdentityCapture(
      new AgentStatusObservedPaneIdentities()
    )

    capture.observe(
      makeEnrichedStatus({
        receivedAt: 1000,
        stateStartedAt: 1000,
        providerSession: { key: 'session_id', id: 'sess-durable' },
        payload: { agentType: 'claude', state: 'working', prompt: 'turn 1' }
      })
    )
    capture.observeDrop('tab-1::leaf-1')
    for (let i = 0; i < 35; i += 1) {
      capture.observe(
        makeEnrichedStatus({
          receivedAt: 1100 + i,
          stateStartedAt: 1100 + i,
          providerSessionOnly: true,
          providerSession: { key: 'session_id', id: `meta-${i}` }
        })
      )
    }
    capture.observe(
      makeEnrichedStatus({
        receivedAt: 2000,
        stateStartedAt: 2000,
        providerSession: undefined,
        payload: { agentType: 'claude', state: 'done', prompt: 'turn 2' }
      })
    )

    expect(replayThroughResume(capture).replayedSessionIds).toEqual(['sess-durable', undefined])
  })

  it('preserves sleep-demoting transitions and OpenCode alias clears across startup eviction', () => {
    const sleepCapture = new AgentStatusObservedPaneIdentityCapture(
      new AgentStatusObservedPaneIdentities()
    )
    sleepCapture.observe(
      makeEnrichedStatus({
        receivedAt: 1000,
        stateStartedAt: 1000,
        providerSession: { key: 'session_id', id: 'sess-wake' },
        payload: { agentType: 'claude', state: 'working', prompt: 'resumed' }
      })
    )
    sleepCapture.observe(
      makeEnrichedStatus({
        receivedAt: 1001,
        stateStartedAt: 1001,
        providerSession: { key: 'session_id', id: 'sess-wake' },
        payload: { agentType: 'claude', state: 'done', prompt: 'resumed' }
      })
    )
    for (let i = 0; i < 35; i += 1) {
      sleepCapture.observe(
        makeEnrichedStatus({
          receivedAt: 1100 + i,
          stateStartedAt: 1100 + i,
          providerSessionOnly: true,
          providerSession: { key: 'session_id', id: `meta-${i}` }
        })
      )
    }
    const replayedStates: string[] = []
    sleepCapture.attach(
      {
        getAgentStatusTerminalHandleForPaneKey: () => undefined,
        getAgentStatusOrchestrationContextForPaneKey: () => undefined,
        getTerminalProcessIncarnation: () => null
      },
      (enriched) => {
        if (!enriched.providerSessionOnly) {
          replayedStates.push(enriched.payload.state)
        }
      }
    )
    expect(replayedStates).toEqual(['working', 'done'])

    const aliasCapture = new AgentStatusObservedPaneIdentityCapture(
      new AgentStatusObservedPaneIdentities()
    )
    for (const [idx, agentType] of (
      ['opencode', 'opencode2', 'claude', 'opencode'] as const
    ).entries()) {
      aliasCapture.observe(
        makeEnrichedStatus({
          receivedAt: 1000 + idx,
          stateStartedAt: 1000 + idx,
          providerSession: undefined,
          payload: { agentType, state: 'done', prompt: '' }
        })
      )
    }
    for (let i = 0; i < 35; i += 1) {
      aliasCapture.observe(
        makeEnrichedStatus({
          receivedAt: 1100 + i,
          stateStartedAt: 1100 + i,
          providerSessionOnly: true,
          providerSession: { key: 'session_id', id: `meta-${i}` }
        })
      )
    }
    const replayedAgents: (string | undefined)[] = []
    aliasCapture.attach(
      {
        getAgentStatusTerminalHandleForPaneKey: () => undefined,
        getAgentStatusOrchestrationContextForPaneKey: () => undefined,
        getTerminalProcessIncarnation: () => null
      },
      (enriched) => {
        if (!enriched.providerSessionOnly) {
          replayedAgents.push(enriched.payload.agentType)
        }
      }
    )
    expect(replayedAgents).toContain('claude')
  })
})
