import { describe, expect, it } from 'vitest'
import { coordinatorMessageAction } from './coordinator-message-routing'
describe('coordinator message routing', () => {
  it('never silently drops owner attention', () => {
    for (const type of ['question', 'handoff', 'escalation', 'decision_gate'] as const) {
      expect(coordinatorMessageAction({ type })).toBe('owner_attention')
    }
  })
  it('keeps lifecycle reports on scheduler path', () => {
    expect(coordinatorMessageAction({ type: 'worker_done' })).toBe('reconcile')
    expect(coordinatorMessageAction({ type: 'merge_ready' })).toBe('reconcile')
  })
})
