import { describe, expect, it } from 'vitest'
import { queueSplitHold } from './queued-message-split-hold'

// A split Send-all's later parts wait for the person. A restart's hold may later be released, so
// it does not count as already holding them.
const card = (sequence: number) => ({
  state: 'waiting',
  holdReason: null,
  queuedAt: { epoch: 'e', sequence },
  unattended: false
})
const stop = { reason: 'stopped' as const, since: { epoch: 'e', sequence: 10 } }
const restart = { reason: 'restarted' as const, since: { epoch: 'e', sequence: 10 } }

describe('queueSplitHold', () => {
  it('holds from the split when a later part is not held', () => {
    expect(queueSplitHold([], [card(3)])).toEqual({})
    expect(queueSplitHold([stop], [card(3), card(12)])).toEqual({})
  })

  it('writes nothing when a hold the person lifts already covers every part', () => {
    expect(queueSplitHold([stop], [card(3), card(4)])).toBeNull()
  })

  it('holds from the restart boundary when a restart holds a part', () => {
    expect(queueSplitHold([restart], [card(3)])).toEqual({ since: 10 })
    expect(queueSplitHold([stop, restart], [card(3)])).toBeNull()
  })
})
