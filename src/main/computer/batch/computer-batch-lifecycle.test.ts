import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComputerBatchResult, ComputerBatchRun } from '#shared/computer/computer-batch-types'
import {
  runOverseenComputerBatch,
  setComputerBatchOversight,
  stopComputerBatchRun,
  type ComputerBatchOversight
} from './computer-batch-oversight'

const timings = {
  stepMs: [],
  settleMs: 0,
  observeMs: 0,
  settled: true,
  helperMs: 0,
  transportMs: 0
}
const notes = { bundleId: 'com.apple.Notes', name: 'Notes' }
const request = { app: 'Notes', steps: [{ do: 'type' as const, text: 'x' }] }

// Stands in for the sidecar and helper: a batch is theirs from `admit` until `finish` is called.
function helperHolding(reply: (batch: ComputerBatchRun) => Partial<ComputerBatchResult>) {
  const received: ComputerBatchRun[] = []
  const finishers: (() => void)[] = []
  const send = async (batch: ComputerBatchRun, admit: () => void): Promise<ComputerBatchResult> => {
    admit()
    received.push(batch)
    await new Promise<void>((resolve) => finishers.push(resolve))
    return { runId: batch.runId ?? '', results: [], timings, ...reply(batch) }
  }
  return { send, received, finish: () => finishers.shift()?.() }
}

describe('step batch lifecycle', () => {
  const asked = vi.fn(async () => true)

  beforeEach(() => {
    vi.useFakeTimers()
    asked.mockClear()
    const oversight: ComputerBatchOversight = {
      begin: () => {},
      step: () => {},
      end: () => {},
      approvedApps: async () => [notes.bundleId],
      askApproval: asked,
      cancelApproval: () => false,
      approvalPending: () => false,
      pointerLeadMs: () => 0
    }
    setComputerBatchOversight(oversight)
  })

  afterEach(() => {
    setComputerBatchOversight(null)
    vi.useRealTimers()
  })

  it('keeps a stop that arrives before its batch, for a short while only', async () => {
    const helper = helperHolding(() => ({ results: [{ ok: true }] }))
    // Nothing is running yet, so the stop does not claim to have stopped anything.
    expect(await stopComputerBatchRun('run-1', async () => false)).toBe(false)

    const stopped = await runOverseenComputerBatch({ ...request, runId: 'run-1' }, helper.send)
    expect(stopped.interrupted).toBe('user_stop')
    expect(helper.received).toEqual([])

    // The stop was for that batch alone, and one nobody followed up on does not wait forever.
    await stopComputerBatchRun('run-2', async () => false)
    await vi.advanceTimersByTimeAsync(16_000)
    for (const runId of ['run-1', 'run-2']) {
      const running = runOverseenComputerBatch({ ...request, runId }, helper.send)
      await vi.advanceTimersByTimeAsync(0)
      helper.finish()
      expect((await running).results).toEqual([{ ok: true }])
    }
  })

  it('stops the helper by an id of its own, so a stop cannot reach the next batch under the same run id', async () => {
    const helper = helperHolding(() => ({ results: [{ ok: true }] }))
    const toHelper: (string | undefined)[] = []
    const stopInHelper = async (attempt: string | undefined): Promise<boolean> => {
      toHelper.push(attempt)
      return false
    }

    const first = runOverseenComputerBatch({ ...request, runId: 'run-1' }, helper.send)
    await vi.advanceTimersByTimeAsync(0)
    // The helper keeps answering "nothing to stop", so the stop is tried again for a while.
    const stopping = stopComputerBatchRun('run-1', stopInHelper)
    await vi.advanceTimersByTimeAsync(120)
    helper.finish()
    const firstResult = await first
    const second = runOverseenComputerBatch({ ...request, runId: 'run-1' }, helper.send)
    await vi.advanceTimersByTimeAsync(3_000)
    await stopping
    helper.finish()

    const [firstAttempt, secondAttempt] = helper.received.map((batch) => batch.runId)
    expect(firstAttempt).not.toBe('run-1')
    expect(secondAttempt).not.toBe(firstAttempt)
    expect(new Set(toHelper)).toEqual(new Set([firstAttempt]))
    // The caller still sees its own id.
    expect(firstResult.runId).toBe('run-1')
    expect((await second).results).toEqual([{ ok: true }])
  })

  it('drops a stop for a batch that already ended, so the next batch under that run id runs', async () => {
    const helper = helperHolding(() => ({ results: [{ ok: true }] }))

    const first = runOverseenComputerBatch({ ...request, runId: 'run-1' }, helper.send)
    await vi.advanceTimersByTimeAsync(0)
    helper.finish()
    await first
    expect(await stopComputerBatchRun('run-1', async () => false)).toBe(false)
    const second = runOverseenComputerBatch({ ...request, runId: 'run-1' }, helper.send)
    await vi.advanceTimersByTimeAsync(0)
    helper.finish()

    expect((await second).results).toEqual([{ ok: true }])
  })

  it('answers a batch stopped while it waits its turn at once, and lets none overtake the one running', async () => {
    const helper = helperHolding(() => ({ results: [{ ok: true }] }))

    const first = runOverseenComputerBatch({ ...request, runId: 'run-1' }, helper.send)
    const second = runOverseenComputerBatch({ ...request, runId: 'run-2' }, helper.send)
    await vi.advanceTimersByTimeAsync(0)
    expect(await stopComputerBatchRun('run-2', async () => false)).toBe(true)
    expect((await second).interrupted).toBe('user_stop')
    const third = runOverseenComputerBatch({ ...request, runId: 'run-3' }, helper.send)
    await vi.advanceTimersByTimeAsync(0)
    // The first is still with the helper, so the third has not been sent.
    expect(helper.received).toHaveLength(1)
    helper.finish()
    await first
    await vi.advanceTimersByTimeAsync(0)
    helper.finish()

    expect((await third).results).toEqual([{ ok: true }])
    expect(helper.received).toHaveLength(2)
  })

  it('ends a stopped batch that is still waiting for the list of approved apps', async () => {
    const helper = helperHolding(() => ({ results: [{ ok: true }] }))
    setComputerBatchOversight({
      begin: () => {},
      step: () => {},
      end: () => {},
      // Storage that never answers, as while an Allow is being saved to a stalled disk.
      approvedApps: () => new Promise(() => {}),
      askApproval: asked,
      cancelApproval: () => false,
      approvalPending: () => false,
      pointerLeadMs: () => 0
    })

    const running = runOverseenComputerBatch(request, helper.send)
    await vi.advanceTimersByTimeAsync(0)
    expect(await stopComputerBatchRun(undefined, async () => false)).toBe(true)

    expect((await running).interrupted).toBe('user_stop')
    expect(helper.received).toHaveLength(0)
  })

  it('opens no question when the batch was stopped while the helper checked the app', async () => {
    const helper = helperHolding(() => ({
      stoppedAt: 0,
      interrupted: 'needs_approval',
      approval: notes
    }))

    const running = runOverseenComputerBatch(request, helper.send)
    await vi.advanceTimersByTimeAsync(0)
    expect(await stopComputerBatchRun(undefined, async () => true)).toBe(true)
    helper.finish()
    const result = await running

    expect(result.interrupted).toBe('user_stop')
    expect(asked).not.toHaveBeenCalled()
    expect(helper.received).toHaveLength(1)
  })
})
