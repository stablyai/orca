import { describe, expect, it } from 'vitest'
import type { AgentHookEventPayload } from '../listener-event'
import { reduceHostTurnEnd } from './agent-hook-turn-end-timing'

const doneRow = (turnKey: string, endedAt: number) => ({
  payload: {
    state: 'done' as const,
    prompt: '',
    mainAgent: { state: 'done' as const, stateStartedAt: 1 }
  },
  turnEndedAt: endedAt,
  turnEndDisposition: 'identified' as const,
  hostTurn: { owner: 'claude:s1', currentTurnKey: turnKey, completed: { turnKey, endedAt } }
})

const event = (hookEventName: string, sessionBoundary = false): AgentHookEventPayload => ({
  paneKey: 'pane',
  connectionId: null,
  source: 'claude',
  hookEventName,
  providerSession: { key: 'session_id', id: 's1' },
  payload: { state: 'done', prompt: '', ...(sessionBoundary ? { sessionBoundary: true } : {}) }
})

describe('reduceHostTurnEnd boundary stamp', () => {
  it('leaves a compaction restatement adoptable', () => {
    const restated = reduceHostTurnEnd(
      doneRow('turn:1', 1_000),
      event('PostCompact', true),
      2_000,
      true
    )
    expect(restated.hostTurn?.boundary).toBeUndefined()
  })

  it('stamps a replayed session boundary so a later restatement keeps the provenance', () => {
    const replayed = reduceHostTurnEnd(
      doneRow('turn:1', 1_000),
      { ...event('SessionStart', true), isReplay: true },
      2_000,
      true
    )

    expect(replayed.hostTurn?.boundary).toBe(true)
  })

  it('stamps a session boundary durably and clears it when a turn completes', () => {
    const restated = reduceHostTurnEnd(
      doneRow('turn:1', 1_000),
      event('SessionStart', true),
      2_000,
      true
    )

    expect(restated.hostTurn).toMatchObject({
      currentTurnKey: 'turn:1',
      completed: { turnKey: 'turn:1', endedAt: 1_000 },
      boundary: true
    })
    // The stamp survives an event name being dropped later; the next turn end clears it.
    const completed = reduceHostTurnEnd(
      { ...doneRow('turn:1', 1_000), ...restated },
      event('Stop'),
      3_000,
      true
    )
    expect(completed.hostTurn?.boundary).toBeUndefined()
  })
})
