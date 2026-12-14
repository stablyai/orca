import { describe, expect, it } from 'vitest'
import { AWAIT_WAKE } from '../../receipt-next'
import { withAutomationWait } from './automation-coordinator-start'

const automation = { from: 'automation:nightly' }
const wait = 'Orca cannot wake automation:nightly'

describe('withAutomationWait', () => {
  it('replaces the wake instruction on a remote receipt and keeps its warning', () => {
    const warning = ' remote-1 cannot report a worker that stops without worker_done.'
    const receipt = { dispatchId: 'ctx_1', runId: 'run_1', next: `${AWAIT_WAKE}${warning}` }
    const result = withAutomationWait(automation, {}, receipt, { mode: 'terminal' })
    expect(result).toMatchObject({ dispatchId: 'ctx_1', mode: 'terminal' })
    expect(result).toHaveProperty(
      'next',
      expect.stringMatching(new RegExp(`^${wait}.*--run run_1 --wait.*${warning}$`))
    )
  })

  it('leaves terminal callers and other instructions alone', () => {
    const receipt = { next: AWAIT_WAKE }
    expect(withAutomationWait({ from: 'term_abc' }, {}, receipt)).toEqual(receipt)
    const other = { next: 'Fix the flags.' }
    expect(withAutomationWait(automation, {}, other)).toEqual(other)
  })
})
