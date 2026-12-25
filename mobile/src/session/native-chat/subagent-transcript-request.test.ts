import { describe, expect, it } from 'vitest'
import {
  SUBAGENT_TRANSCRIPT_IDLE,
  UNPROVEN_SUBAGENT_ID,
  subagentTranscriptReducer,
  type SubagentTranscriptBinding,
  type SubagentTranscriptEvent,
  type SubagentTranscriptState
} from './subagent-transcript-request'

const paneA: SubagentTranscriptBinding = { paneKey: 'pane-a', sessionKey: 's1', epoch: 'e1' }
const paneB: SubagentTranscriptBinding = { paneKey: 'pane-b', sessionKey: 's2', epoch: 'e1' }

function run(events: SubagentTranscriptEvent[], start = SUBAGENT_TRANSCRIPT_IDLE) {
  return events.reduce<SubagentTranscriptState>(subagentTranscriptReducer, start)
}

const request = (intentId: string, childId: string, paneKey: string | null = 'pane-a') =>
  ({ type: 'request', request: { intentId, childId, paneKey } }) as const
const rows = (binding: SubagentTranscriptBinding, ids: string[], settled = true) =>
  ({ type: 'rows', binding, drawable: new Set(ids), settled }) as const

describe('subagentTranscriptReducer', () => {
  it('waits for the intended pane, opens there, and stays open on same-binding rows', () => {
    const waiting = run([request('i1', 'x'), rows(paneB, ['x'])])
    expect(waiting).toEqual({
      kind: 'waiting',
      request: { intentId: 'i1', childId: 'x', paneKey: 'pane-a' },
      lastIntentId: 'i1'
    })
    const pending = run([rows(paneA, [], false)], waiting)
    expect(pending).toBe(waiting)
    const open = run([rows(paneA, ['x'])], pending)
    const expected = {
      kind: 'open',
      childId: 'x',
      binding: paneA,
      intentId: 'i1',
      lastIntentId: 'i1'
    }
    expect(open).toEqual(expected)
    expect(run([rows({ ...paneA }, ['x', 'y']), request('i1', 'x')], open)).toBe(open)
  })

  it('closes, ignores echoes, and reopens only on a new intent for the same child', () => {
    const closed = run([request('i1', 'x'), rows(paneA, ['x']), { type: 'close' }])
    expect(closed).toEqual({ kind: 'idle', lastIntentId: 'i1' })
    expect(run([request('i1', 'x'), rows(paneA, ['x'])], closed)).toBe(closed)
    const reopened = run([request('i2', 'x'), rows(paneA, ['x'])], closed)
    expect(reopened).toEqual({
      kind: 'open',
      childId: 'x',
      binding: paneA,
      intentId: 'i2',
      lastIntentId: 'i2'
    })
    expect(run([{ type: 'close' }], reopened)).toEqual({ kind: 'idle', lastIntentId: 'i2' })
  })

  it('lets the newest request win', () => {
    expect(run([request('a', 'x'), request('b', 'y'), rows(paneA, ['x', 'y'])])).toEqual({
      kind: 'open',
      childId: 'y',
      binding: paneA,
      intentId: 'b',
      lastIntentId: 'b'
    })
  })

  it('reports unavailable once and acknowledges only the matching intent', () => {
    const unavailable = run([request('i1', 'x'), rows(paneA, ['y'])])
    expect(unavailable).toEqual({
      kind: 'unavailable',
      request: { intentId: 'i1', childId: 'x', paneKey: 'pane-a' },
      lastIntentId: 'i1'
    })
    expect(run([{ type: 'acknowledge', intentId: 'stale' }], unavailable)).toBe(unavailable)
    const idle = run([{ type: 'acknowledge', intentId: 'i1' }], unavailable)
    expect(idle).toEqual({ kind: 'idle', lastIntentId: 'i1' })
    expect(run([request('i1', 'x'), rows(paneA, ['x'])], idle)).toBe(idle)
    // An unproven child is unavailable at once, without waiting for rows that could never name it.
    expect(run([request('i2', UNPROVEN_SUBAGENT_ID)]).kind).toBe('unavailable')
  })

  it('drops an open sheet when the binding changes and never revives it', () => {
    for (const changed of [
      { ...paneA, sessionKey: 's9' },
      { ...paneA, epoch: 'e2' }
    ]) {
      const dropped = run([request('i1', 'x'), rows(paneA, ['x']), rows(changed, ['x'])])
      expect(dropped).toEqual({ kind: 'idle', lastIntentId: 'i1' })
      expect(run([rows(paneA, ['x'])], dropped)).toBe(dropped)
    }
  })
})
