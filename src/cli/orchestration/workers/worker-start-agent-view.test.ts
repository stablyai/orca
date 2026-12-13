import { describe, expect, it } from 'vitest'
import { formatWorkerStart } from './worker-output'
import { WORKER_START_VIEW, type WorkerStartAgentReceipt } from './worker-start-agent-view'

describe('worker-start CLI warning rendering', () => {
  const failedReceipt: WorkerStartAgentReceipt = {
    dispatchId: 'ctx_1',
    taskId: 'task_1',
    state: 'failed',
    failedStage: 'dispatch_input',
    lastError: 'The dispatch preamble was not delivered (providerRejected): Unknown model ID: foo.',
    warning:
      'Antigravity could not find model \x1b[31mfoo\x1b[0m.\nThe user may need to update their Antigravity CLI.'
  }

  it('preserves sanitized warning alongside lastError in WORKER_START_VIEW', () => {
    const fields = WORKER_START_VIEW.fields(failedReceipt)
    expect(fields.lastError).toBe(failedReceipt.lastError)
    expect(fields.warning).toBe(
      'Antigravity could not find model foo. The user may need to update their Antigravity CLI.'
    )
  })

  it('renders sanitized Warning line alongside lastError in formatWorkerStart', () => {
    const text = formatWorkerStart(failedReceipt)
    expect(text).toContain(`dispatch_input: ${failedReceipt.lastError}`)
    expect(text).toContain(
      'Warning: Antigravity could not find model foo. The user may need to update their Antigravity CLI.'
    )
  })
})
