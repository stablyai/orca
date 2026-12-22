import { describe, expect, it } from 'vitest'
import { buildDispatchPreamble } from './worker-dispatch-preamble'

describe('Persistant context in worker preambles', () => {
  it('places persisted context before the task block', () => {
    const preamble = buildDispatchPreamble({
      taskId: 'task-1',
      dispatchId: 'dispatch-1',
      taskSpec: 'Run the focused tests',
      coordinatorHandle: 'term-coordinator',
      workerHandle: 'term-worker',
      contextNotes: 'Objective: keep the work bounded\nAuthority: no deployment'
    })

    expect(preamble).toContain(
      '=== PERSISTANT CONTEXT ===\nObjective: keep the work bounded\nAuthority: no deployment\n=== END PERSISTANT CONTEXT ==='
    )
    expect(preamble.indexOf('=== PERSISTANT CONTEXT ===')).toBeLessThan(
      preamble.indexOf('=== TASK ===')
    )
  })

  it('omits the section when no persisted context exists', () => {
    const preamble = buildDispatchPreamble({
      taskId: 'task-1',
      dispatchId: 'dispatch-1',
      taskSpec: 'Run the focused tests',
      coordinatorHandle: 'term-coordinator',
      workerHandle: 'term-worker'
    })

    expect(preamble).not.toContain('=== PERSISTANT CONTEXT ===')
  })
})
