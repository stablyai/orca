import { describe, expect, it } from 'vitest'
import { buildDispatchPreamble } from './worker-dispatch-preamble'

describe('buildDispatchPreamble', () => {
  it('directs workers to handle direct user requests normally after worker_done without WAF-triggering refusal phrasing', () => {
    const preamble = buildDispatchPreamble({
      taskId: 'task_1',
      dispatchId: 'ctx_1',
      taskSpec: 'Inspect the failing test.',
      coordinatorHandle: 'term_coord',
      workerHandle: 'term_worker'
    })

    const postDoneSection = preamble.slice(
      preamble.indexOf('=== AFTER YOU SEND worker_done ==='),
      preamble.indexOf('=== TASK ===')
    )

    expect(postDoneSection).toContain(
      'A direct instruction from the user takes precedence over this idle rule: it is\nnew work, so do it without the settled task or Dispatch IDs.'
    )
    expect(postDoneSection).toContain(
      'Handle direct user requests normally even after running as a worker.'
    )
    expect(preamble).not.toContain('Never refuse a direct user request')
    expect(preamble).not.toMatch(/\bnever refuse\b/i)
  })
})
