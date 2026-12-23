import { describe, expect, it } from 'vitest'
import { ticketStepPlace, type StepEvent } from './ticket-step-place'

const event = (type: string, data: Record<string, unknown>): StepEvent => ({
  type,
  data,
  createdAt: '2026-01-01T00:00:00.000Z'
})
const reached = (step: string | null) => event('step.reached', { step })

// As the engine's dispatcher writes them: a kind on any step means every move is recorded.
const STEPS = [
  { name: 'Spec', kind: 'agent' },
  { name: 'Build', kind: 'agent' },
  { name: 'Test', kind: 'agent' },
  { name: 'Merge', kind: 'person' }
]

describe('ticketStepPlace', () => {
  it('follows every recorded move, also backwards', () => {
    const events = [
      reached('Spec'),
      reached('Build'),
      reached('Test'),
      event('step.returned', { step: 'Test', returnsTo: 'Build', returns: 1 }),
      reached('Merge'),
      event('step.outdated', { step: 'Merge', returnsTo: 'Test', commit: 'b2' }),
      event('approval.requested', { step: 'Merge' }),
      reached(null)
    ]
    expect(events.map((_, index) => ticketStepPlace(STEPS, events.slice(0, index + 1)))).toEqual([
      0, 1, 2, 1, 3, 2, 2, 4
    ])
  })

  it('names no step the engine did not record', () => {
    const toChore = event('ticket.updated', { changes: { workflowName: 'chore' } })
    expect(ticketStepPlace(STEPS, [])).toBeNull()
    expect(ticketStepPlace(STEPS, [reached('Gone')])).toBeNull()
    expect(ticketStepPlace([...STEPS, STEPS[1]], [reached('Build')])).toBeNull()
    expect(ticketStepPlace(STEPS, [reached('Build'), toChore])).toBeNull()
  })

  it('knows a workflow without step kinds only while it waits for an approval', () => {
    const plain = [{ name: 'Build' }, { name: 'Ship' }, { name: 'Tell' }]
    const asked = event('approval.requested', { step: 'Ship' })
    const decided = (decision: string) => event('approval.decided', { step: 'Ship', decision })
    expect(ticketStepPlace(plain, [asked])).toBe(1)
    expect(ticketStepPlace(plain, [asked, decided('rejected')])).toBe(1)
    expect(ticketStepPlace(plain, [asked, decided('approved')])).toBeNull()
  })
})
