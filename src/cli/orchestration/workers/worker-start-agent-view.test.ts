import { describe, expect, it } from 'vitest'
import { formatWorkerStart } from './worker-output'
import { WORKER_START_VIEW, type WorkerStartAgentReceipt } from './worker-start-agent-view'

describe('worker-start CLI warning rendering', () => {
  it('preserves sanitized warning alongside lastError in WORKER_START_VIEW and formatWorkerStart', () => {
    const receipt: WorkerStartAgentReceipt = {
      dispatchId: 'ctx_1',
      taskId: 'task_1',
      state: 'failed',
      failedStage: 'dispatch_input',
      lastError:
        'The dispatch preamble was not delivered (providerRejected): Unknown model ID: foo.',
      warning:
        'Antigravity could not find model \x1b[31mfoo\x1b[0m.\nThe user may need to update their Antigravity CLI.'
    }
    const clean =
      'Antigravity could not find model foo. The user may need to update their Antigravity CLI.'
    expect(WORKER_START_VIEW.fields(receipt)).toMatchObject({
      lastError: receipt.lastError,
      warning: clean
    })
    const text = formatWorkerStart(receipt)
    expect(text).toContain(`dispatch_input: ${receipt.lastError}`)
    expect(text).toContain(`Warning: ${clean}`)
  })
})
