import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from './rpc-test-harness'
import { parseMessageTypes } from './routing'

const harness = createOrchestrationRpcHarness()

afterEach(() => {
  harness.cleanup()
  vi.restoreAllMocks()
})

describe('parseMessageTypes', () => {
  it('lists valid MESSAGE_TYPES in the Invalid --types error', async () => {
    const expected =
      'Invalid --types: ask. Valid types: status, dispatch, worker_done, merge_ready, escalation, handoff, decision_gate, question, heartbeat'
    expect(() => parseMessageTypes('worker_done,ask')).toThrow(expected)

    const { ctx, activeRunId } = harness.setup()
    await expect(
      harness.call(
        'orchestration.check',
        { run: activeRunId, terminal: 'term_coord', types: 'worker_done,ask' },
        ctx
      )
    ).rejects.toThrow(expected)
  })
})
